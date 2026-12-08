import { randomUUID } from "node:crypto";

import { Client as PgClient } from "pg";
import { assert, expect, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { materialVersionSchema } from "@merit/applications/domain";
import type { AssistantCommand } from "@merit/assistant/wire";
import { changeWorkspaceContact } from "@merit/contacts/server";
import { withDatabase, type Database } from "@merit/db";
import { contactWork } from "@merit/grantmaking/testing/contact-work";
import { roundTest } from "@merit/grantmaking/testing/rounds";
import { actor, workspaceSlug } from "@merit/organizations/testing/workspace";
import {
  reviewRevisionSchema,
  type AiReviewer,
  type AiReviewerRequest,
} from "@merit/reviews/domain";
import {
  executeAiReviewRun,
  settleInterruptedAiReviewRun,
  saveApplicationReview,
  type AiReviewRunWork,
} from "@merit/reviews/server";
import { inlineReviewerDelivery } from "@merit/reviews/testing";
import { criteriaVersionSchema } from "@merit/rounds/domain";

import { createAssistantHost, createAssistantRuntime } from "../src/server/assistant/host.server";
import type { EmailSender } from "../src/server/email/email-delivery.server";
import { reviewerMessageDelivery } from "../src/worker/delivery";

const it = roundTest
  .extend("runtime", { scope: "file" }, async ({ database }) => database.createRuntimeConnection())
  .extend("committee", async ({ db, database, rounds }) => {
    const address = await rounds.createApplication("Community gardens");
    const assessmentId = randomUUID();
    const reviewers = [];
    for (const [index, name] of ["Alex", "Jo", "Sam", "Lee"].entries()) {
      const userId = name.toLowerCase();
      const email = userId + "@example.test";
      const contactId = randomUUID();
      const contact = await changeWorkspaceContact(
        db,
        actor,
        {
          workspaceSlug,
          contactId,
          action: "create",
          details: { name, email, affiliation: "" },
        },
        contactWork,
      );
      assert(contact.status === "ok");
      const basis = {
        ...address,
        expectedRevision: reviewRevisionSchema.parse(index),
        expectedApplicationVersion: materialVersionSchema.parse(1),
        expectedCriteriaVersion: criteriaVersionSchema.parse(1),
      };
      if (index === 0) {
        const assessment = await saveApplicationReview(db, actor, {
          ...basis,
          change: {
            action: "record",
            id: assessmentId,
            contactId,
            requestId: null,
            previousId: null,
            content: {
              applicationVersion: basis.expectedApplicationVersion,
              criteriaVersion: basis.expectedCriteriaVersion,
              date: null,
              position: null,
              amount: null,
              reasoning: "Volunteer cover needs clarification.",
              observations: [],
            },
          },
        });
        assert(assessment.status === "ok");
        continue;
      }
      await database.client.query(
        "insert into app_users (id, name, clerk_user_id) values ($1, $2, $1)",
        [userId, name],
      );
      await database.client.query(
        "insert into memberships (organization_id, user_id, email, role) values ('alder', $1, $2, 'reviewer')",
        [userId, email],
      );
      const requestId = randomUUID();
      const request = await saveApplicationReview(db, actor, {
        ...basis,
        change: { action: "request", id: requestId, contactId, replacesId: null },
      });
      assert(request.status === "ok");
      reviewers.push({ contactId, requestId, name, email });
    }
    return { address, applicationId: address.publicId, assessmentId, reviewers };
  });

const calls = (...tools: Array<[string, Record<string, unknown>]>) =>
  Response.json({
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          content: null,
          tool_calls: tools.map(([name, input]) => ({
            type: "function",
            function: { name, arguments: JSON.stringify({ input }) },
          })),
        },
      },
    ],
  });

const answer = (content: string) =>
  Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });

const source = z.object({
  kind: z.string(),
  recordId: z.string(),
  version: z.string(),
  key: z.string(),
});

const receipts = async (url: RequestInfo | URL, init?: RequestInit) => {
  const body: unknown = await new Request(url, init).json();
  const { messages } = z
    .object({ messages: z.array(z.object({ role: z.string(), content: z.string().nullable() })) })
    .parse(body);
  return messages
    .filter((m) => m.role === "tool")
    .map((m) =>
      z
        .object({ result: z.record(z.string(), z.unknown()), evidence: z.array(source) })
        .parse(JSON.parse(m.content ?? "")),
    );
};

const snapshot = z.object({
  id: z.string(),
  status: z.string(),
  pendingDelivery: z.literal(true).optional(),
  messages: z.array(
    z.object({ role: z.string(), text: z.string(), citations: z.array(source).optional() }),
  ),
  progress: z.array(z.object({ name: z.string(), citations: z.array(source) })),
  groups: z.array(
    z.object({
      id: z.string(),
      actions: z.array(
        z.object({
          id: z.string(),
          status: z.string(),
          canRetry: z.boolean(),
          preview: z.object({
            name: z.string(),
            input: z.record(z.string(), z.unknown()),
            effects: z.array(z.string()),
            targets: z.array(z.unknown()),
          }),
        }),
      ),
    }),
  ),
});

type Runtime = Parameters<typeof withDatabase>[0];

/** The assistant host over a runtime connection, with its turns driven in process. */
const harness = (
  runtime: Runtime,
  sendEmail: EmailSender,
  aiReviewer?: AiReviewer & {
    releaseForCleanup?: () => void;
    attemptEnded?: (error?: unknown) => void;
  },
  { deliverReviewAbort = true } = {},
) => {
  const database_ = <T>(operation: (db: Database) => Promise<T>) =>
    withDatabase(runtime, operation);

  const deliverInline = inlineReviewerDelivery(
    reviewerMessageDelivery({
      database: database_,
      invitationOrigin: "https://merit.test",
      sendEmail,
    }),
  );
  const controllers = new Map<string, AbortController>();
  const attempts: Promise<void>[] = [];
  const failures: unknown[] = [];

  const settleProvider = async () => {
    await Promise.all(attempts);
    if (failures.length) {
      throw new AggregateError(failures, "Review execution failed.");
    }
  };

  const dependencies = {
    database: database_,
    invitationOrigin: "https://merit.test",
    aiReviewProvider: aiReviewer,
    startReviewWork: async (work: AiReviewRunWork) => {
      const controller = new AbortController();
      controllers.set(work.runId, controller);
      attempts.push(
        executeAiReviewRun(database_, work, { reviewer: aiReviewer }, controller.signal).then(
          () => aiReviewer?.attemptEnded?.(),
          (error: unknown) => {
            failures.push(error);
            aiReviewer?.attemptEnded?.(error);
          },
        ),
      );
      return true;
    },
    stopReviewWork: async (work: AiReviewRunWork) => {
      if (deliverReviewAbort) {
        controllers.get(work.runId)?.abort();
      }
    },
    startReviewerMessage: deliverInline,
  };
  const model = { provider: "openai", apiKey: "test", model: "gpt-4.1-mini" } as const;
  // The workflow's own tests cover Temporal; here a wake drives the same turns in process.
  const driver = createAssistantRuntime(dependencies, model);

  // As the workflow does: look again after a step that waited, until nothing is left to drive.
  let ending = false;

  // Background polling stops while a test settles a claim itself, and the steps it has in flight.
  let paused = false;
  const inflight = new Set<Promise<unknown>>();
  const manualSteps = new Set<Promise<unknown>>();

  const fetchModel = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetchModel);
  onTestFinished(async () => {
    ending = true;
    try {
      aiReviewer?.releaseForCleanup?.();
      await Promise.allSettled([...inflight, ...manualSteps]);
      await settleProvider();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  const drive = async (...address: Parameters<typeof driver.turns.advance>) => {
    try {
      while (!ending && !paused) {
        const advancing = driver.turns.advance(...address);
        inflight.add(advancing);
        const outcome = await advancing.finally(() => inflight.delete(advancing));
        if (outcome === "finished") {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } catch (error) {
      // A step that was in flight when the test ended meets a dropped database.
      if (!ending) {
        throw error;
      }
    }
  };

  const host = createAssistantHost(
    {
      ...dependencies,
      // The in-process driver already polls while this conversation has work.
      notifyConversationStopped: async () => {},
      wakeConversation: async ({ userId, workspaceSlug, conversationId }) => {
        void drive({ userId }, workspaceSlug, conversationId);
        return true;
      },
    },
    model,
  );

  const command = (
    input: AssistantCommand,
    who = actor,
    workspace = workspaceSlug,
    signal = new AbortController().signal,
  ) => host.command(who, workspace, input, signal);

  /** One step by a second worker, as another activity would run it. */
  const step = (id: string) => {
    if (ending) {
      throw new Error("Cannot advance a conversation after test teardown has started.");
    }
    const advancing = driver.turns.advance(actor, workspaceSlug, id);
    manualSteps.add(advancing);
    return advancing.finally(() => manualSteps.delete(advancing));
  };

  const pause = async () => {
    paused = true;
    await Promise.all(inflight);
  };

  return { command, fetchModel, step, pause, settleProvider };
};

it(
  "investigates committee evidence, previews three invitations, and recovers only the failed email after disconnect",
  { timeout: 30_000 },
  async ({ database, runtime, rounds, committee: { applicationId, assessmentId, reviewers } }) => {
    const attempts: Array<{ id: string; to: string }> = [];
    const delivered: string[] = [];
    const failedEmail = "sam@example.test";

    const sendEmail: EmailSender = async ({ id, to }) => {
      const firstAttempt = !attempts.some((attempt) => attempt.to === to);
      attempts.push({ id, to });
      if (to === failedEmail && firstAttempt) {
        throw new Error("Temporary mail failure");
      }
      delivered.push(to);
    };

    const { command, fetchModel } = harness(runtime, sendEmail);

    const admin = { userId: "birch-manager" };
    expect((await command({ action: "set_consent", enabled: true })).status).toBe(403);
    expect((await command({ action: "set_consent", enabled: true }, admin, "birch")).status).toBe(
      200,
    );
    expect((await command({ action: "create" })).status).toBe(403);
    expect(fetchModel).not.toHaveBeenCalled();
    await database.client.query(
      "insert into memberships (organization_id, user_id, role, administration) values ('alder','birch-manager','member','administrator')",
    );
    expect((await command({ action: "set_consent", enabled: true }, admin)).status).toBe(200);
    const created = await command({ action: "create" });
    expect(created.status).toBe(201);
    const { id } = snapshot.parse(await created.json());

    const open = async () => snapshot.parse(await (await command({ action: "open", id })).json());

    const untilSettled = async () => {
      return vi.waitFor(
        async () => {
          const saved = await open();
          expect(saved.pendingDelivery).toBeUndefined();
          expect(saved.status).not.toBe("running");
          return saved;
        },
        { timeout: 10_000, interval: 50 },
      );
    };

    fetchModel
      .mockResolvedValueOnce(calls(["list_applications", { roundId: rounds.pageInput.publicId }]))
      .mockImplementationOnce(async (...args) => {
        const [listed] = await receipts(...args);
        const [app] = z
          .tuple([z.object({ applicationId: z.string(), applicationVersion: z.number() })])
          .parse(listed?.result.applications);
        return calls(
          [
            "get_application_content",
            {
              applicationId: app.applicationId,
              section: "material",
              materialVersion: app.applicationVersion,
            },
          ],
          ["list_application_reviews", { applicationId: app.applicationId }],
        );
      })
      .mockImplementationOnce(async (...args) => {
        const history = await receipts(...args);
        const reviews = z
          .array(z.object({ kind: z.string(), id: z.string() }))
          .parse(history.at(-1)?.result.reviews);
        const assessment = reviews.find((entry) => entry.kind === "assessment");
        assert(assessment);
        return calls([
          "get_application_content",
          { applicationId, section: "assessment", entryId: assessment.id },
        ]);
      })
      .mockImplementationOnce(async (...args) => {
        const history = await receipts(...args);
        expect(
          history.some((item) =>
            String(item.result.content).includes("Weekly community activities."),
          ),
        ).toBe(true);
        expect(history.at(-1)?.result.content).toContain("Volunteer cover needs clarification.");
        const sources = history.flatMap((item) => item.evidence);
        const material = sources.find((s) => s.kind === "material" && s.recordId === applicationId);
        const assessment = sources.find(
          (s) => s.kind === "assessment" && s.recordId === assessmentId,
        );
        assert(material && assessment);
        return answer(
          `The application proposes weekly activities [${material.key}]. Alex flagged volunteer cover [${assessment.key}].`,
        );
      });

    expect(
      (
        await command({
          action: "start",
          id,
          message: "Which applications need attention before committee?",
          page: `/app/alder/rounds/${rounds.pageInput.publicId}`,
        })
      ).status,
    ).toBe(202);
    let researched = await untilSettled();
    while (researched.status === "awaiting_approval") {
      const group = researched.groups.find((item) =>
        item.actions.some((action) => action.status === "waiting"),
      );
      assert(group);
      const actionIds = group.actions
        .filter((action) => action.status === "waiting")
        .map((action) => action.id);
      expect(
        (await command({ action: "approve", id, previewId: group.id, actionIds })).status,
      ).toBe(202);
      researched = await untilSettled();
    }
    expect(researched.status).toBe("completed");
    expect(researched.messages.at(-1)).toMatchObject({
      role: "assistant",
      citations: [
        { kind: "material", recordId: applicationId, version: "1" },
        { kind: "assessment", recordId: assessmentId, version: "1" },
      ],
    });

    fetchModel.mockResolvedValueOnce(
      calls(
        ...reviewers.map(({ requestId }): [string, Record<string, unknown>] => [
          "invite_reviewer",
          { applicationId, requestId, commandId: randomUUID(), dueDate: null },
        ]),
      ),
    );
    expect(
      (
        await command({
          action: "start",
          id,
          message: "Invite Jo, Sam and Lee to review this application.",
        })
      ).status,
    ).toBe(202);
    const waiting = await untilSettled();
    expect(waiting.status).toBe("awaiting_approval");
    const group = waiting.groups.find((item) =>
      item.actions.some((action) => action.preview.name === "invite_reviewer"),
    );
    assert(group);
    expect(group.actions).toMatchObject(
      reviewers.map(({ requestId, email }) => ({
        status: "waiting",
        preview: {
          name: "invite_reviewer",
          input: { applicationId, requestId },
          effects: [`Send invitation email to ${email}.`],
        },
      })),
    );
    for (const [index, reviewer] of reviewers.entries()) {
      expect(group.actions[index]?.preview.targets).toContainEqual(
        expect.objectContaining({
          kind: "contact",
          id: reviewer.contactId,
          label: reviewer.name,
        }),
      );
    }

    const invitationRows = async () =>
      (
        await database.client.query<{
          request_id: string;
          id: string | null;
          recipient: string | null;
          status: string | null;
        }>(
          "select a.request_id, m.id, m.recipient, m.status from review_assignments a left join reviewer_messages m on m.assignment_id=a.id where a.case_id=$1 order by m.recipient",
          [applicationId],
        )
      ).rows;

    const stale = await command({
      action: "approve",
      id,
      previewId: "superseded",
      actionIds: ["missing"],
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ status: "conflict" });
    expect(await open()).toEqual(waiting);
    expect(await invitationRows()).toEqual([]);
    expect(attempts).toEqual([]);

    fetchModel.mockImplementationOnce(async (...args) => {
      const keys = (await receipts(...args)).flatMap((receipt) =>
        receipt.evidence.map((item) => `[${item.key}]`),
      );
      return answer(`Two invitations were delivered and one delivery failed. ${keys.join(" ")}`);
    });
    const tab = new AbortController();
    expect(
      (
        await command(
          {
            action: "approve",
            id,
            previewId: group.id,
            actionIds: group.actions.map((action) => action.id),
          },
          actor,
          workspaceSlug,
          tab.signal,
        )
      ).status,
    ).toBe(202);
    tab.abort();
    await vi.waitFor(() => expect(attempts).toHaveLength(3), { timeout: 10_000 });
    const returned = await untilSettled();
    expect(returned.status).toBe("completed");
    expect(returned.messages.at(-1)?.text).toContain("one delivery failed");
    const invitations = returned.groups.find((item) => item.id === group.id);
    expect(invitations?.actions.map((item) => item.status)).toEqual([
      "succeeded",
      "failed",
      "succeeded",
    ]);
    const failed = invitations?.actions.find((item) => item.canRetry);
    assert(failed);
    const partial = await invitationRows();
    expect(partial).toMatchObject(
      [...reviewers]
        .sort((a, b) => a.email.localeCompare(b.email))
        .map(({ requestId, email }) => ({
          request_id: requestId,
          recipient: email,
          status: email === failedEmail ? "failed" : "sent",
        })),
    );
    expect(delivered).toEqual(["jo@example.test", "lee@example.test"]);

    const modelCalls = fetchModel.mock.calls.length;
    const retried = await command({
      action: "retry",
      id,
      previewId: group.id,
      actionId: failed.id,
    });
    expect(retried.status).toBe(202);
    expect(snapshot.parse(await retried.json())).toMatchObject({
      status: "completed",
      pendingDelivery: true,
    });
    const completed = await untilSettled();
    expect(completed.status).toBe("completed");
    expect(
      completed.groups.find((item) => item.id === group.id)?.actions.map((item) => item.status),
    ).toEqual(["succeeded", "succeeded", "succeeded"]);
    expect(await invitationRows()).toEqual(partial.map((row) => ({ ...row, status: "sent" })));
    const originalMessage = partial.find((row) => row.recipient === failedEmail);
    assert(originalMessage?.id);
    expect(attempts.filter((item) => item.to === failedEmail).map((item) => item.id)).toEqual([
      originalMessage.id,
      originalMessage.id,
    ]);
    expect(delivered.toSorted()).toEqual(reviewers.map((reviewer) => reviewer.email).toSorted());
    expect(fetchModel).toHaveBeenCalledTimes(modelCalls);
  },
);

it(
  "previews an AI review run, saves it only on approval and cites it as an AI review",
  { timeout: 30_000 },
  async ({ database, runtime, committee: { applicationId } }) => {
    const review = vi.fn(async ({ input }: AiReviewerRequest) => ({
      criteria: [
        {
          criterionId: null,
          claims: [
            {
              text: "Activities run weekly.",
              citations: [
                {
                  source: input.application.answers[0]?.questionId,
                  part: "response",
                  quote: "Weekly community activities",
                },
              ],
            },
          ],
          gaps: ["Volunteer cover is not described."],
          strengths: [],
          weaknesses: [],
          concerns: [],
        },
      ],
      questions: [],
      reasoning: "Weekly and clear.",
      position: "Fund",
      amount: { minorUnits: "8000", currency: "EUR" },
    }));
    const { command, fetchModel } = harness(runtime, async () => {}, {
      provider: "OpenAI",
      model: "scripted",
      review,
    });

    await database.client.query(
      "insert into memberships (organization_id, user_id, role, administration) values ('alder','birch-manager','member','administrator')",
    );
    expect(
      (await command({ action: "set_consent", enabled: true }, { userId: "birch-manager" })).status,
    ).toBe(200);
    const { id } = snapshot.parse(await (await command({ action: "create" })).json());

    const settled = async () =>
      vi.waitFor(
        async () => {
          const saved = snapshot.parse(await (await command({ action: "open", id })).json());
          expect(saved.status).not.toBe("running");
          return saved;
        },
        { timeout: 10_000, interval: 50 },
      );

    const savedRows = async () =>
      (
        await database.client.query<{ provenance_interface: string }>(
          "select provenance_interface from ai_reviews",
        )
      ).rows;

    fetchModel.mockResolvedValueOnce(calls(["run_ai_review", { applicationId }]));
    expect(
      (await command({ action: "start", id, message: "Run an AI review of this application." }))
        .status,
    ).toBe(202);
    const waiting = await settled();
    expect(waiting.status).toBe("awaiting_approval");
    const [group] = waiting.groups;
    assert(group);
    expect(group.actions[0]?.preview).toMatchObject({
      name: "run_ai_review",
      effects: [
        "Sends this application's entered fields and the round's criteria to OpenAI (scripted). Attached PDFs and their filenames stay in Merit.",
        "Saves a new AI review.",
      ],
      targets: [
        {
          kind: "application",
          id: applicationId,
          version: "application version 1, criteria version 1",
        },
      ],
    });
    expect(review).not.toHaveBeenCalled();
    expect(await savedRows()).toEqual([]);

    fetchModel.mockImplementationOnce(async (...args) => {
      const sources = (await receipts(...args)).flatMap((item) => item.evidence);
      const saved = sources.find((item) => item.kind === "ai_review");
      assert(saved);
      return answer(`Merit AI proposes funding in full [${saved.key}].`);
    });
    expect(
      (
        await command({
          action: "approve",
          id,
          previewId: group.id,
          actionIds: group.actions.map((action) => action.id),
        })
      ).status,
    ).toBe(202);
    const completed = await settled();
    expect(completed.status).toBe("completed");
    expect(completed.messages.at(-1)?.citations).toMatchObject([
      { kind: "ai_review", version: "1" },
    ]);
    expect(review).toHaveBeenCalledOnce();
    expect(await savedRows()).toEqual([{ provenance_interface: "assistant" }]);
    expect(
      (
        await database.client.query(
          "select actor_user_id, provenance from audit_events where target_type = 'ai_review'",
        )
      ).rows,
    ).toEqual([{ actor_user_id: actor.userId, provenance: { interface: "assistant" } }]);
  },
);

/** A reviewer whose provider call waits until the test lets it answer, as a slow provider does. */
const slowReviewer = (output: (request: AiReviewerRequest) => unknown, honorsStop = true) => {
  let releaseForCleanup: () => void = () => {};

  const cleanup = new Promise<void>((resolve) => {
    releaseForCleanup = resolve;
  });
  const gate: { release: () => void } = { release: () => {} };

  let reportStart: (failure?: { error: unknown }) => void = () => {};

  const checkpoint = new Promise<{ error: unknown } | undefined>((resolve) => {
    reportStart = resolve;
  });

  const attemptEnded = (
    error: unknown = new Error("Review execution ended before reaching the provider."),
  ) => reportStart({ error });

  const waitForStart = async () => {
    const failure = await checkpoint;
    if (failure) {
      throw failure.error;
    }
  };

  const review = vi.fn(async (request: AiReviewerRequest) => {
    reportStart();
    const reply = new Promise<void>((resolve, reject) => {
      gate.release = resolve;
      if (honorsStop) {
        request.signal?.addEventListener("abort", () => reject(new Error("The run was stopped.")));
      }
    });
    await Promise.race([reply, cleanup]);
    return output(request);
  });
  return {
    reviewer: { provider: "OpenAI", model: "scripted", review, releaseForCleanup, attemptEnded },
    review,
    waitForStart,
    release: () => gate.release(),
  };
};

const reviewOutput = ({ input }: AiReviewerRequest) => ({
  criteria: [
    {
      criterionId: null,
      claims: [
        {
          text: "Activities run weekly.",
          citations: [
            {
              source: input.application.answers[0]?.questionId,
              part: "response",
              quote: "Weekly community activities",
            },
          ],
        },
      ],
      gaps: [],
      strengths: [],
      weaknesses: [],
      concerns: [],
    },
  ],
  questions: [],
  reasoning: "Weekly and clear.",
  position: "Fund",
  amount: { minorUnits: "8000", currency: "EUR" },
});

/** A consented conversation whose AI review run is approved and under way in the provider. */
const approvedRun = async (
  database: { client: { query: (sql: string, values?: unknown[]) => Promise<unknown> } },
  command: ReturnType<typeof harness>["command"],
  applicationId: string,
) => {
  const fetchModel = vi.mocked(fetch);
  await database.client.query(
    "insert into memberships (organization_id, user_id, role, administration) values ('alder','birch-manager','member','administrator')",
  );
  await command({ action: "set_consent", enabled: true }, { userId: "birch-manager" });
  const { id } = snapshot.parse(await (await command({ action: "create" })).json());

  const read = async () => snapshot.parse(await (await command({ action: "open", id })).json());

  fetchModel.mockResolvedValueOnce(calls(["run_ai_review", { applicationId }]));
  await command({ action: "start", id, message: "Run an AI review of this application." });
  const waiting = await vi.waitFor(
    async () => {
      const saved = await read();
      expect(saved.status).toBe("awaiting_approval");
      return saved;
    },
    { timeout: 10_000, interval: 50 },
  );
  const [group] = waiting.groups;
  assert(group);
  fetchModel.mockImplementation(async (...args) => {
    const saved = (await receipts(...args))
      .flatMap((item) => item.evidence)
      .find((item) => item.kind === "ai_review");
    return answer(saved ? `Merit AI proposes funding [${saved.key}].` : "No AI review was saved.");
  });
  await command({
    action: "approve",
    id,
    previewId: group.id,
    actionIds: group.actions.map((action) => action.id),
  });
  return { id, group, read, fetchModel };
};

type Client = {
  query: <T = Record<string, unknown>>(sql: string, values?: unknown[]) => Promise<{ rows: T[] }>;
};

/** How many sessions of this database's runtime role sit in a transaction without running a statement. */
const openRuntimeTransactions = async (client: Client) => {
  const { rows } = await client.query<{ count: string }>(
    `select count(*) from pg_stat_activity
     where datname = current_database() and usename like '%\\_runtime' and state like 'idle in transaction%'`,
  );
  return Number(rows[0]?.count);
};

it(
  "runs an approved AI review with no conversation lock or open transaction, while the application stays writable",
  { timeout: 30_000 },
  async ({ db, database, runtime, committee: { address, applicationId, reviewers } }) => {
    const provider = slowReviewer(reviewOutput);
    const { command, step } = harness(runtime, async () => {}, provider.reviewer);
    const { id, read } = await approvedRun(database, command, applicationId);
    await provider.waitForStart();

    // The probe sees runtime sessions: one parked in a transaction is counted, so a zero below is a
    // finding about the run and not a view the probe cannot see.
    const parked = new PgClient({ connectionString: runtime });
    await parked.connect();
    try {
      await parked.query("begin");
      await parked.query("select 1");
      expect(await openRuntimeTransactions(database.client)).toBeGreaterThanOrEqual(1);
      await parked.query("rollback");
    } finally {
      await parked.end();
    }

    // The conversation row is free: nothing holds its lock, and no backend waits in a transaction.
    await database.client.query("begin");
    await database.client.query(
      "select id from assistant_conversations where id = $1 for update nowait",
      [id],
    );
    await database.client.query("rollback");
    // A worker's own short transaction can be seen between two statements, but one held open
    // through the provider call would stay.
    await vi.waitFor(async () => expect(await openRuntimeTransactions(database.client)).toBe(0), {
      timeout: 5_000,
      interval: 25,
    });
    // The conversation can be read, and a second worker leaves the live claim alone.
    expect(await read()).toMatchObject({
      status: "running",
      groups: [{ actions: [{ status: "reviewing" }] }],
    });
    expect(await step(id)).toBe("waiting");
    expect(provider.review).toHaveBeenCalledOnce();

    // Another write to the same application commits during the run.
    const [reviewer] = reviewers;
    assert(reviewer);
    const other = await saveApplicationReview(db, actor, {
      ...address,
      expectedRevision: reviewRevisionSchema.parse(4),
      expectedApplicationVersion: materialVersionSchema.parse(1),
      expectedCriteriaVersion: criteriaVersionSchema.parse(1),
      change: {
        action: "record",
        id: randomUUID(),
        contactId: reviewer.contactId,
        requestId: reviewer.requestId,
        previousId: null,
        content: {
          applicationVersion: materialVersionSchema.parse(1),
          criteriaVersion: criteriaVersionSchema.parse(1),
          date: null,
          position: null,
          amount: null,
          reasoning: "Recorded while the AI review ran.",
          observations: [],
        },
      },
    });
    expect(other.status).toBe("ok");

    provider.release();
    await vi.waitFor(async () => expect((await read()).status).toBe("completed"), {
      timeout: 10_000,
      interval: 50,
    });
    expect((await database.client.query("select id from ai_reviews")).rows).toHaveLength(1);
  },
);

it(
  "cancels an outstanding review and offers no retry when the manager stops the action",
  { timeout: 30_000 },
  async ({ database, runtime, committee: { applicationId } }) => {
    const stopped = slowReviewer(reviewOutput);
    const { command } = harness(runtime, async () => {}, stopped.reviewer);
    const { id, group, read } = await approvedRun(database, command, applicationId);
    await stopped.waitForStart();
    expect((await command({ action: "stop", id })).status).toBe(200);

    expect((await database.client.query("select state from ai_review_runs")).rows).toEqual([
      { state: "cancelled" },
    ]);
    expect((await database.client.query("select id from ai_reviews")).rows).toEqual([]);
    expect(await read()).toMatchObject({
      status: "stopped",
      groups: [{ actions: [{ status: "stopped", canRetry: false }] }],
    });
    expect(group.actions).toHaveLength(1);
  },
);

it(
  "withdrawal stops the conversation and cancels its accepted review",
  { timeout: 30_000 },
  async ({ database, runtime, committee: { applicationId } }) => {
    const provider = slowReviewer(reviewOutput, false);
    const { command, settleProvider } = harness(runtime, async () => {}, provider.reviewer);
    const { read } = await approvedRun(database, command, applicationId);
    await provider.waitForStart();
    try {
      expect(
        (await command({ action: "set_consent", enabled: false }, { userId: "birch-manager" }))
          .status,
      ).toBe(200);
      expect(provider.review.mock.calls[0]?.[0].signal?.aborted).toBe(true);
      expect((await database.client.query("select state from ai_review_runs")).rows).toEqual([
        { state: "cancelled" },
      ]);
      expect(await read()).toMatchObject({
        status: "stopped",
        groups: [{ actions: [{ status: "stopped" }] }],
      });
    } finally {
      provider.release();
      await settleProvider();
    }
    expect((await database.client.query("select state from ai_review_runs")).rows).toEqual([
      { state: "cancelled" },
    ]);
    expect((await database.client.query("select id from ai_reviews")).rows).toEqual([]);
  },
);

for (const action of ["stop", "delete"] as const) {
  it(
    `${action} cancels the durable run when its worker keeps going after the cancellation request`,
    { timeout: 30_000 },
    async ({ database, runtime, committee: { applicationId } }) => {
      const provider = slowReviewer(reviewOutput, false);
      const { command, settleProvider } = harness(runtime, async () => {}, provider.reviewer, {
        deliverReviewAbort: false,
      });
      const { id } = await approvedRun(database, command, applicationId);
      await provider.waitForStart();
      try {
        expect((await command({ action, id })).status).toBe(200);
        const opened = await command({ action: "open", id });
        if (action === "delete") {
          expect(opened.status).toBe(404);
        } else {
          expect(opened.status).toBe(200);
          expect(snapshot.parse(await opened.json()).status).toBe("stopped");
        }
        const request = provider.review.mock.calls[0]?.[0];
        expect(request?.signal?.aborted).toBe(false);
      } finally {
        provider.release();
        await settleProvider();
      }
      expect((await database.client.query("select state from ai_review_runs")).rows).toEqual([
        { state: "cancelled" },
      ]);
      expect((await database.client.query("select id from ai_reviews")).rows).toEqual([]);
      expect(provider.review).toHaveBeenCalledTimes(1);
    },
  );
}

/** Wait for runtime sessions queued directly or indirectly behind this transaction. */
const waitForLockQueue = (client: Client, count: number) =>
  vi.waitFor(
    async () => {
      const { rows } = await client.query<{ count: number }>(
        `with recursive waiting(pid) as (
           select pid from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))
           union
           select l.pid from pg_locks l join waiting w on w.pid = any(pg_blocking_pids(l.pid)) where not l.granted
         ) select count(*)::int as count from waiting`,
      );
      expect(rows[0]?.count).toBe(count);
    },
    { timeout: 10_000, interval: 50 },
  );

it.for(["save", "stop"] as const)(
  "records the winning outcome when %s queues first and both operations are blocked",
  { timeout: 30_000 },
  async (first, { database, runtime, committee: { applicationId } }) => {
    const provider = slowReviewer(reviewOutput);
    const { command, pause, settleProvider } = harness(runtime, async () => {}, provider.reviewer, {
      deliverReviewAbort: false,
    });
    const { id, group, read } = await approvedRun(database, command, applicationId);
    const original = group.actions[0];
    assert(original);
    const runId = z.uuid().parse(original.preview.input.runId);
    await provider.waitForStart();
    await pause();
    let stopping: ReturnType<typeof command> | undefined;
    await database.client.query("begin");
    try {
      // Saving and Stop arbitrate on the run row, even when other grant work holds the case.
      await database.client.query(
        "select run_id from ai_review_runs where organization_id = 'alder' and run_id = $1 for update",
        [runId],
      );
      if (first === "save") {
        provider.release();
        await waitForLockQueue(database.client, 1);
        stopping = command({ action: "stop", id });
      } else {
        stopping = command({ action: "stop", id });
        await waitForLockQueue(database.client, 1);
        provider.release();
      }
      await waitForLockQueue(database.client, 2);
    } finally {
      const unlock = database.client.query("rollback");
      provider.release();
      const settled = await Promise.allSettled([unlock, stopping, settleProvider()]);
      expect(settled.filter((result) => result.status === "rejected")).toEqual([]);
    }
    const response = await stopping;
    expect(response.status).toBe(200);
    const stopped = snapshot.parse(await response.json());
    expect(stopped).toMatchObject({
      status: "stopped",
      groups: [
        {
          actions: [
            {
              id: original.id,
              status: first === "save" ? "succeeded" : "stopped",
              canRetry: false,
            },
          ],
        },
      ],
    });
    expect(await read()).toEqual(stopped);
    expect(
      (await command({ action: "retry", id, previewId: group.id, actionId: original.id })).status,
    ).toBe(409);
    expect((await database.client.query("select run_id, state from ai_review_runs")).rows).toEqual([
      { run_id: runId, state: first === "save" ? "saved" : "cancelled" },
    ]);
    expect((await database.client.query("select run_id from ai_reviews")).rows).toEqual(
      first === "save" ? [{ run_id: runId }] : [],
    );
    expect(provider.review).toHaveBeenCalledTimes(1);
  },
);

it.for(["stop", "withdraw consent"] as const)(
  "records the committed review when %s races its unobserved success",
  { timeout: 30_000 },
  async (reason, { database, runtime, committee: { applicationId } }) => {
    const provider = slowReviewer(reviewOutput);
    const { command, pause, settleProvider } = harness(runtime, async () => {}, provider.reviewer);
    const { id, group, read } = await approvedRun(database, command, applicationId);
    await provider.waitForStart();
    await pause();
    provider.release();
    await settleProvider();
    expect((await read()).groups[0]?.actions[0]?.status).toBe("reviewing");
    const stopped =
      reason === "stop"
        ? await command({ action: "stop", id })
        : await command({ action: "set_consent", enabled: false }, { userId: "birch-manager" });
    expect(stopped.status).toBe(200);
    const stoppedConversation =
      reason === "stop" ? snapshot.parse(await stopped.json()) : await read();
    expect(stoppedConversation.status).toBe("stopped");
    const action = stoppedConversation.groups[0]?.actions[0];
    assert(action);
    expect(action).toMatchObject({ status: "succeeded", canRetry: false });
    if (reason === "withdraw consent") {
      await command({ action: "set_consent", enabled: true }, { userId: "birch-manager" });
    }
    expect(
      (await command({ action: "retry", id, previewId: group.id, actionId: action.id })).status,
    ).toBe(409);
    const saved = await database.client.query<{ id: string; run_id: string }>(
      "select id, run_id from ai_reviews",
    );
    expect(saved.rows).toMatchObject([{ run_id: z.uuid().parse(action.preview.input.runId) }]);
    const citations = stoppedConversation.progress
      .filter((item) => item.name === "run_ai_review")
      .flatMap((item) => item.citations);
    expect(citations).toMatchObject([{ kind: "ai_review", recordId: saved.rows[0]?.id }]);
    expect(provider.review).toHaveBeenCalledTimes(1);
  },
);

it(
  "a replacement assistant step recovers a saved review without another provider call",
  { timeout: 30_000 },
  async ({ database, runtime, committee: { applicationId } }) => {
    const provider = slowReviewer(reviewOutput);
    const { command, pause, step, settleProvider } = harness(
      runtime,
      async () => {},
      provider.reviewer,
    );
    const { id, group, read } = await approvedRun(database, command, applicationId);
    await provider.waitForStart();
    await pause();
    expect(await step(id)).toBe("waiting");
    provider.release();
    await settleProvider();
    expect(await step(id)).toBe("progressed");
    await step(id);
    const runId = z.uuid().parse(group.actions[0]?.preview.input.runId);
    const saved = await database.client.query<{ id: string }>(
      "select id from ai_reviews where run_id = $1",
      [runId],
    );
    expect(saved.rows).toHaveLength(1);
    const completed = await read();
    expect(completed).toMatchObject({
      status: "completed",
      groups: [{ actions: [{ status: "succeeded", canRetry: false }] }],
    });
    expect(completed.messages.at(-1)?.citations).toMatchObject([
      { kind: "ai_review", recordId: saved.rows[0]?.id },
    ]);
    expect(provider.review).toHaveBeenCalledTimes(1);
  },
);

it(
  "keeps an interrupted provider attempt unconfirmed even after a late reply and requires fresh approval to send again",
  { timeout: 30_000 },
  async ({ database, runtime, committee: { applicationId } }) => {
    const provider = slowReviewer(reviewOutput, false);
    const { command, pause, step, settleProvider } = harness(
      runtime,
      async () => {},
      provider.reviewer,
    );
    const { id, group, read } = await approvedRun(database, command, applicationId);
    await provider.waitForStart();
    await pause();
    const original = group.actions[0];
    assert(original);
    const runId = z.uuid().parse(original.preview.input.runId);
    await settleInterruptedAiReviewRun((operation) => withDatabase(runtime, operation), {
      organizationId: "alder",
      runId,
    });
    await step(id);
    await step(id);
    expect((await read()).groups[0]?.actions[0]).toMatchObject({
      status: "failed",
      canRetry: true,
    });
    provider.release();
    await settleProvider();
    expect(
      (await database.client.query("select state from ai_review_runs where run_id = $1", [runId]))
        .rows,
    ).toEqual([{ state: "unconfirmed" }]);
    expect((await database.client.query("select id from ai_reviews")).rows).toEqual([]);
    expect(
      (await command({ action: "retry", id, previewId: group.id, actionId: original.id })).status,
    ).toBe(202);
    expect(await step(id)).toBe("finished");
    const awaitingApproval = await read();
    expect(awaitingApproval.status).toBe("awaiting_approval");
    const replacement = awaitingApproval.groups[1];
    assert(replacement);
    expect(replacement.actions[0]?.status).toBe("waiting");
    const replacementRunId = z.uuid().parse(replacement.actions[0]?.preview.input.runId);
    expect(replacementRunId).not.toBe(runId);
    expect(
      (
        await database.client.query("select run_id from ai_review_runs where run_id = $1", [
          replacementRunId,
        ])
      ).rows,
    ).toEqual([]);
    expect(provider.review).toHaveBeenCalledTimes(1);
    expect(
      (
        await command({
          action: "approve",
          id,
          previewId: replacement.id,
          actionIds: replacement.actions.map((action) => action.id),
        })
      ).status,
    ).toBe(202);
    await step(id);
    await vi.waitFor(() => expect(provider.review).toHaveBeenCalledTimes(2), {
      timeout: 10_000,
      interval: 50,
    });
    provider.release();
    await settleProvider();
    await step(id);
    expect((await read()).groups[1]?.actions[0]?.status).toBe("succeeded");
    expect((await database.client.query("select run_id from ai_reviews")).rows).toEqual([
      { run_id: replacementRunId },
    ]);
    expect(provider.review).toHaveBeenCalledTimes(2);
  },
);
