import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { assert, expect, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { materialVersionSchema } from "@merit/applications/domain";
import type { AssistantCommand } from "@merit/assistant/wire";
import { assistantConversationWorkflowId } from "@merit/assistant/workflow";
import { changeWorkspaceContact } from "@merit/contacts/server";
import { withDatabase, type Database } from "@merit/db";
import { contactWork } from "@merit/grantmaking/testing/contact-work";
import { roundTest } from "@merit/grantmaking/testing/rounds";
import { providerAdmissionLimits } from "@merit/organizations/domain";
import { actor, workspaceSlug } from "@merit/organizations/testing/workspace";
import {
  reviewRevisionSchema,
  type AiReviewer,
  type AiReviewerRequest,
} from "@merit/reviews/domain";
import { saveApplicationReview, type ReviewerMessageWork } from "@merit/reviews/server";
import { createReviewService } from "@merit/reviews/server";
import { inlineReviewerDelivery } from "@merit/reviews/testing";
import { aiReviewRunWorkflowId } from "@merit/reviews/workflow/ai-review";
import { criteriaVersionSchema } from "@merit/rounds/domain";
import { currentTraceId } from "@merit/telemetry";
import {
  ensureServerTelemetry,
  shutdownServerTelemetry,
  traceServerRequest,
} from "@merit/telemetry/server";
import { singleKey } from "@merit/workflows/encryption";
import {
  readTestTemporalConfig,
  startTestWorker,
  storedHistoryIncludes,
  uniqueName,
  type TestWorker,
} from "@merit/workflows/testing";

import { createAssistantHost, createAssistantRuntime } from "../src/server/assistant/host.server";
import { assistantTurnConcurrency } from "../src/server/background-work-config.server";
import { createBackgroundWork } from "../src/server/background-work.server";
import { createActivities } from "../src/worker/activities";
import { createAssistantActivities } from "../src/worker/assistant-activities";
import { reviewerMessageDelivery } from "../src/worker/delivery";

// Runs against the Compose Temporal service: `docker compose up -d --wait`.
const config = readTestTemporalConfig(process.env);
const workflowsPath = fileURLToPath(
  new URL("../src/worker/workflows.workflow.ts", import.meta.url),
);

// Short pacing keeps each test to seconds; production waits longer between looks.
const timing = {
  stepTimeoutMs: 60_000,
  // Detect a worker that stopped heartbeating quickly enough to test recovery.
  heartbeatTimeoutMs: 3000,
  idleInitialMs: 100,
  idleMaxMs: 300,
  maxFailures: 3,
  stepsPerRun: 100,
};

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

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const source = z.object({ key: z.string() });

/** An answer that cites every source the model has been shown, as the assistant requires. */
const cited = (text: string) => async (url: RequestInfo | URL, init?: RequestInit) => {
  const body: unknown = await new Request(url, init).json();
  const { messages } = z
    .object({ messages: z.array(z.object({ role: z.string(), content: z.string().nullable() })) })
    .parse(body);
  const keys = messages
    .filter((message) => message.role === "tool")
    .flatMap(
      (message) =>
        z.object({ evidence: z.array(source) }).parse(JSON.parse(message.content ?? "")).evidence,
    )
    .map((item) => `[${item.key}]`);
  return answer(`${text} ${keys.join(" ")}`.trim());
};

const snapshot = z.object({
  id: z.string(),
  status: z.string(),
  messages: z.array(z.object({ role: z.string(), text: z.string() })),
  groups: z.array(
    z.object({
      id: z.string(),
      actions: z.array(z.object({ id: z.string(), status: z.string() })),
    }),
  ),
});

const it = roundTest
  .extend("runtime", { scope: "file" }, async ({ database }) => database.createRuntimeConnection())
  .extend("scenario", async ({ database, db, rounds, runtime }, { onCleanup }) => {
    const address = await rounds.createApplication("Community gardens");
    const contactId = randomUUID();
    const contact = await changeWorkspaceContact(
      db,
      actor,
      {
        workspaceSlug,
        contactId,
        action: "create",
        details: { name: "Sam", email: "sam@example.test", affiliation: "" },
      },
      contactWork,
    );
    assert(contact.status === "ok");
    await database.client.query(
      "insert into app_users (id, name, clerk_user_id) values ('sam','Sam','sam')",
    );
    await database.client.query(
      "insert into memberships (organization_id, user_id, email, role) values ('alder','sam','sam@example.test','reviewer')",
    );
    const requestId = randomUUID();
    const request = await saveApplicationReview(db, actor, {
      ...address,
      expectedRevision: reviewRevisionSchema.parse(0),
      expectedApplicationVersion: materialVersionSchema.parse(1),
      expectedCriteriaVersion: criteriaVersionSchema.parse(1),
      change: { action: "request", id: requestId, contactId, replacesId: null },
    });
    assert(request.status === "ok");
    await database.client.query(
      "insert into memberships (organization_id, user_id, role, administration) values ('alder','birch-manager','member','administrator')",
    );

    const run = <T>(operation: (db: Database) => Promise<T>) => withDatabase(runtime, operation);

    const delivered: string[] = [];
    // `hold` keeps an assistant invitation pending until the test lets the email through, as a
    // slow provider does; `failing` makes the send fail, so the message is recorded as failed.
    const mail: { hold: boolean; failing: boolean; held?: ReviewerMessageWork } = {
      hold: false,
      failing: false,
    };
    const deliverInline = inlineReviewerDelivery(
      reviewerMessageDelivery({
        database: run,
        invitationOrigin: "https://merit.test",
        sendEmail: async ({ to }) => {
          if (mail.failing) {
            throw new Error("The provider is down.");
          }
          delivered.push(to);
        },
      }),
    );

    const startInline = async (work: ReviewerMessageWork) => {
      if (mail.hold) {
        mail.held = work;
        return true;
      }
      return deliverInline(work);
    };

    // The provider behind AI reviews; each test says what a request does.
    const aiReview: { provider: (request: AiReviewerRequest) => Promise<unknown> } = {
      provider: () => Promise.reject(new Error("No AI review is expected.")),
    };
    const aiReviewer: AiReviewer = {
      provider: "OpenAI",
      model: "scripted",
      review: (request) => aiReview.provider(request),
    };

    const queues = { main: uniqueName("assistant"), turns: uniqueName("assistant-turns") };
    let worker: TestWorker | undefined;

    const client = () => {
      assert.isDefined(worker, "The scenario worker is stopped");
      return worker.client;
    };

    const background = createBackgroundWork({
      client,
      taskQueue: queues.main,
      turnTaskQueue: queues.turns,
      assistantTiming: timing,
    });
    const dependencies = {
      database: run,
      invitationOrigin: "https://merit.test",
      aiReviewProvider: aiReviewer,
      startReviewerMessage: startInline,
      startReviewWork: background.startReviewWork,
      stopReviewWork: background.stopReviewWork,
    };
    const model = { provider: "openai", apiKey: "test", model: "gpt-4.1-mini" } as const;
    const driver = createAssistantRuntime(dependencies, model);
    const advance = vi.fn(driver.turns.advance);

    const { activities, executeReviewRun: execute } = createActivities({
      database: run,
      aiReviews: { reviewer: aiReviewer, start: background.startReviewWork },
      reviewerMessages: {
        database: run,
        send: async () => {},
        reviewerUrl: () => "",
        managerUrl: () => "",
      },
      invitations: {
        database: run,
        sendInvitation: async () => {},
        invitationUrl: (token) => token,
      },
      assistant: {
        configured: true,
        needingWork: driver.store.needingWork,
        wake: background.wakeAssistantConversation,
      },
      invitationDispatch: {
        invitationKey: () => singleKey(new Uint8Array(32)),
        start: async () => false,
      },
      reconcileReviewerMessage: async () => "exists",
    });
    const executeReviewRun = vi.fn(execute);

    const startWorker = () =>
      startTestWorker(config, {
        workflows: { workflowsPath },
        taskQueue: queues.main,
        // Abandon an activity after a second to simulate a crash during a model request.
        shutdownForceTime: "1s",
        activities,
        activityQueues: [
          {
            taskQueue: queues.turns,
            activities: {
              ...createAssistantActivities({ configured: true, turns: { advance } }),
              executeReviewRun,
            },
            maxConcurrentActivities: assistantTurnConcurrency,
          },
        ],
      });

    const stopWorker = async () => {
      const active = worker;
      worker = undefined;
      await active?.stop();
    };

    const fetchModel = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchModel);
    onCleanup(async () => {
      try {
        await stopWorker();
      } finally {
        vi.unstubAllGlobals();
      }
    });
    worker = await startWorker();

    const notifyStopped = vi.fn(background.notifyAssistantConversationStopped);
    const host = createAssistantHost(
      {
        ...dependencies,
        wakeConversation: background.wakeAssistantConversation,
        notifyConversationStopped: notifyStopped,
      },
      model,
    );

    const command = (
      input: AssistantCommand,
      who = actor,
      slug = workspaceSlug,
      signal = new AbortController().signal,
    ) => host.command(who, slug, input, signal);

    const admin = { userId: "birch-manager" };
    expect((await command({ action: "set_consent", enabled: true }, admin)).status).toBe(200);

    const create = async () =>
      snapshot.parse(await (await command({ action: "create" })).json()).id;

    const open = async (id: string) =>
      snapshot.parse(await (await command({ action: "open", id })).json());

    const begin = async (id: string, message: string) =>
      expect((await command({ action: "start", id, message })).status).toBe(202);

    const settled = (id: string) =>
      vi.waitFor(
        async () => {
          const saved = await open(id);
          expect(saved.status).not.toBe("running");
          return saved;
        },
        { timeout: 15_000, interval: 50 },
      );

    const workflowId = assistantConversationWorkflowId;

    const status = async (id: string) =>
      (await client().workflow.getHandle(workflowId(id)).describe()).status.name;

    const closed = (id: string) =>
      vi.waitFor(async () => expect(await status(id)).toBe("COMPLETED"), {
        timeout: 15_000,
        interval: 50,
      });

    const history = (id: string, text: string) =>
      storedHistoryIncludes(client(), workflowId(id), config.namespace, text);

    return {
      client,
      queues,
      advance,
      executeReviewRun,
      restartWorker: async (whileStopped: () => Promise<void>) => {
        await stopWorker();
        await whileStopped();
        worker = await startWorker();
      },
      reconcile: () =>
        client().workflow.execute("reconcile", {
          taskQueue: queues.main,
          workflowId: uniqueName("reconcile"),
        }),
      applicationId: address.publicId,
      requestId,
      rounds,
      aiReview,
      database,
      delivered,
      mail,
      release: async () => {
        // The conversation asks for the message, which starts it, within a step or two of Stop.
        const held = await vi.waitFor(
          () => {
            assert(mail.held);
            return mail.held;
          },
          { timeout: 10_000, interval: 50 },
        );
        // A repeated start joins the held delivery until its outcome is durable.
        await deliverInline(held);
        mail.hold = false;
      },
      driver,
      background,
      fetchModel,
      command,
      notifyStopped,
      admin,
      create,
      open,
      begin,
      settled,
      status,
      closed,
      history,
    };
  });

/** A reply to an AI review request that verifies against the application it was sent. */
const reviewReply = ({ input }: AiReviewerRequest) => ({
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

const roundCall = (roundId: string) => calls(["list_applications", { roundId }]);

it(
  "runs each step of a started turn in a workflow, which ends when the turn completes",
  { timeout: 30_000 },
  async ({ scenario: s, rounds }) => {
    const secret = "Which applications mention SECRET-TOKEN-4711?";
    const tracing = { postHog: { host: "https://eu.i.posthog.com", projectToken: "ph_test" } };
    await ensureServerTelemetry(tracing, {
      fetchFn: async () => new Response(null, { status: 202 }),
    });
    onTestFinished(shutdownServerTelemetry);
    const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const seen: (string | undefined)[] = [];
    s.fetchModel
      .mockImplementationOnce(async () => {
        seen.push(currentTraceId());
        return roundCall(rounds.pageInput.publicId);
      })
      .mockImplementationOnce(cited("Nothing needs attention."));
    const id = await s.create();

    await traceServerRequest(
      new Request("https://merit.test/api/assistant/workspace", {
        headers: { traceparent: `00-${traceId}-00f067aa0ba902b7-01`, baggage: secret },
      }),
      tracing,
      async () => {
        await s.begin(id, secret);
        return new Response();
      },
    );

    const done = await s.settled(id);
    expect(seen).toEqual([traceId]);
    expect(done.status).toBe("completed");
    expect(done.messages.at(-1)?.text).toContain("Nothing needs attention.");
    expect(s.fetchModel).toHaveBeenCalledTimes(2);
    await s.closed(id);
    // The stored history is the proof that the messages stayed in Postgres.
    expect(await s.history(id, id)).toBe(true);
    expect(await s.history(id, "SECRET-TOKEN-4711")).toBe(false);
    expect(await s.history(id, "Nothing needs attention")).toBe(false);
    expect(await s.history(id, "birch-manager")).toBe(false);
  },
);

it(
  "starts another workflow run when a finished conversation is asked again",
  { timeout: 30_000 },
  async ({ scenario: s }) => {
    s.fetchModel.mockResolvedValueOnce(answer("First.")).mockResolvedValueOnce(answer("Second."));
    const id = await s.create();
    await s.begin(id, "One?");
    await s.settled(id);
    await s.closed(id);

    await s.begin(id, "Two?");

    expect((await s.settled(id)).messages.at(-1)?.text).toBe("Second.");
    await s.closed(id);
  },
);

it(
  "continues as new to bound its history and still completes the turn",
  { timeout: 30_000 },
  async ({ scenario: s, rounds }) => {
    const small = createBackgroundWork({
      client: s.client,
      taskQueue: s.queues.main,
      turnTaskQueue: s.queues.turns,
      assistantTiming: { ...timing, stepsPerRun: 1 },
    });
    s.fetchModel
      .mockResolvedValueOnce(roundCall(rounds.pageInput.publicId))
      .mockImplementationOnce(cited("Done."));
    const id = await s.create();
    // The host wakes with the injected pacing; start by hand with one step per run.
    const started = await s.driver.turns.start(actor, workspaceSlug, id, { message: "Go." });
    assert(started);

    await small.wakeAssistantConversation({
      userId: actor.userId,
      workspaceSlug,
      conversationId: id,
    });

    expect((await s.settled(id)).status).toBe("completed");
    await s.closed(id);
    const [first] =
      (await s.client().workflow.getHandle(assistantConversationWorkflowId(id)).fetchHistory())
        .events ?? [];
    expect(first?.workflowExecutionStartedEventAttributes?.continuedExecutionRunId).toBeTruthy();
  },
);

it(
  "waits for approval, then resumes when the preview is approved",
  { timeout: 30_000 },
  async ({ scenario: s }) => {
    s.fetchModel.mockResolvedValueOnce(
      calls([
        "invite_reviewer",
        {
          applicationId: s.applicationId,
          requestId: s.requestId,
          commandId: randomUUID(),
          dueDate: null,
        },
      ]),
    );
    const id = await s.create();
    await s.begin(id, "Invite Sam.");
    const waiting = await s.settled(id);
    expect(waiting.status).toBe("awaiting_approval");
    await s.closed(id);
    const [group] = waiting.groups;
    assert(group);
    s.fetchModel.mockImplementationOnce(cited("Sam was invited."));

    expect(
      (
        await s.command({
          action: "approve",
          id,
          previewId: group.id,
          actionIds: group.actions.map((action) => action.id),
        })
      ).status,
    ).toBe(202);

    const done = await s.settled(id);
    expect(done.status).toBe("completed");
    expect(done.groups[0]?.actions.map((action) => action.status)).toEqual(["succeeded"]);
    expect(s.delivered).toEqual(["sam@example.test"]);
    await s.closed(id);
  },
);

/** A model request that ends only when it is aborted, as a real request does. */
const held =
  (requests: Array<AbortSignal | null | undefined>) => (_url: unknown, init?: RequestInit) => {
    requests.push(init?.signal);
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(new DOMException("Aborted", "AbortError")),
      );
    });
  };

it(
  "aborts the in-flight model request when the turn is stopped",
  { timeout: 30_000 },
  async ({ scenario: s }) => {
    const requests: Array<AbortSignal | null | undefined> = [];
    s.fetchModel.mockImplementationOnce(held(requests)).mockResolvedValue(answer("Late."));
    const id = await s.create();
    await s.begin(id, "Think.");
    await vi.waitFor(() => expect(s.fetchModel).toHaveBeenCalledTimes(1));
    expect(requests[0]?.aborted).toBe(false);

    expect((await s.command({ action: "stop", id })).status).toBe(200);

    // The worker observes that its request no longer owns the active attempt.
    await vi.waitFor(() => expect(requests[0]?.aborted).toBe(true), {
      timeout: 10_000,
      interval: 50,
    });
    await s.closed(id);
    expect((await s.open(id)).status).toBe("stopped");
    expect(s.fetchModel).toHaveBeenCalledTimes(1);
  },
);

it(
  "aborts a provider request after membership permissions change without reopening the chat",
  { timeout: 30_000 },
  async ({ scenario: s, database, rounds }) => {
    const request = deferred<AbortSignal>();
    const late = deferred<Response>();
    s.fetchModel
      .mockResolvedValueOnce(roundCall(rounds.pageInput.publicId))
      .mockImplementationOnce(async (_url, init) => {
        assert(init?.signal);
        request.resolve(init.signal);
        return late.promise;
      });
    const id = await s.create();
    await s.begin(id, "Which applications need attention?");
    const signal = await request.promise;
    try {
      await database.client.query(
        "update memberships set role = 'member' where organization_id = 'alder' and user_id = $1",
        [actor.userId],
      );
      await vi.waitFor(() => expect(signal.aborted).toBe(true), { timeout: 10_000 });
    } finally {
      late.resolve(answer("Late private answer."));
    }
    await s.closed(id);
    const { rows } = await database.client.query<{ status: string; messages: unknown }>(
      "select status, state->'messages' as messages from assistant_conversations where id = $1",
      [id],
    );
    expect(rows[0]?.status).toBe("unavailable");
    expect(JSON.stringify(rows[0]?.messages)).not.toContain("Late private answer.");
    expect(s.fetchModel).toHaveBeenCalledTimes(2);
  },
);

it(
  "aborts the in-flight model request and releases its admission when the conversation is deleted",
  { timeout: 30_000 },
  async ({ scenario: s, database }) => {
    const requests: Array<AbortSignal | null | undefined> = [];
    s.fetchModel.mockImplementationOnce(held(requests)).mockResolvedValue(answer("Late."));
    const id = await s.create();
    await s.begin(id, "Think.");
    await vi.waitFor(() => expect(s.fetchModel).toHaveBeenCalledTimes(1));

    expect((await s.command({ action: "delete", id })).status).toBe(200);

    await vi.waitFor(() => expect(requests[0]?.aborted).toBe(true), {
      timeout: 10_000,
      interval: 50,
    });
    await s.closed(id);
    const { rows } = await database.client.query<{ finished: boolean }>(
      `select finished_at is not null as finished from provider_admissions
       where organization_id = $1 and user_id = $2 and kind = 'assistant_step'`,
      [workspaceSlug, actor.userId],
    );
    expect(rows).toEqual([{ finished: true }]);
    expect((await s.command({ action: "delete", id })).status).toBe(404);
  },
);

it(
  "answers afresh and promptly when asked again after a stop",
  { timeout: 30_000 },
  async ({ scenario: s }) => {
    const requests: Array<AbortSignal | null | undefined> = [];
    s.fetchModel.mockImplementationOnce(held(requests)).mockResolvedValue(answer("Fresh."));
    const id = await s.create();
    await s.begin(id, "Think.");
    await vi.waitFor(() => expect(s.fetchModel).toHaveBeenCalledTimes(1));
    expect((await s.command({ action: "stop", id })).status).toBe(200);

    const asked = Date.now();
    await s.begin(id, "Again?");

    expect((await s.settled(id)).messages.at(-1)?.text).toBe("Fresh.");
    // Far below the 90 s a request would otherwise be held.
    expect(Date.now() - asked).toBeLessThan(15_000);
    expect(s.fetchModel).toHaveBeenCalledTimes(2);
    await s.closed(id);
  },
);

it.for(["Stop", "withdrawn consent"] as const)(
  "keeps a fresh request alive when a delayed %s notification arrives",
  { timeout: 40_000 },
  async (ending, { scenario: s }) => {
    const committed = deferred<void>();
    const deliver = deferred<void>();
    s.notifyStopped.mockImplementationOnce(async (id) => {
      committed.resolve();
      await deliver.promise;
      await s.background.notifyAssistantConversationStopped(id);
    });
    const first: AbortSignal[] = [];
    const fresh = deferred<AbortSignal>();
    const reply = deferred<Response>();
    s.fetchModel.mockImplementationOnce(held(first)).mockImplementationOnce(async (_url, init) => {
      assert(init?.signal);
      fresh.resolve(init.signal);
      return reply.promise;
    });
    const id = await s.create();
    await s.begin(id, "Think.");
    await vi.waitFor(() => expect(first).toHaveLength(1));

    const endingResponse =
      ending === "withdrawn consent"
        ? s.command({ action: "set_consent", enabled: false }, s.admin)
        : s.command({ action: "stop", id });
    try {
      await committed.promise;
      if (ending === "withdrawn consent") {
        expect((await s.command({ action: "set_consent", enabled: true }, s.admin)).status).toBe(
          200,
        );
      }
      await s.begin(id, "Again?");
      const signal = await fresh.promise;
      expect(first[0]?.aborted).toBe(true);
      const handle = s.client().workflow.getHandle(assistantConversationWorkflowId(id));
      const before = (await handle.fetchHistory()).events?.length ?? 0;
      deliver.resolve();
      expect((await endingResponse).status).toBe(200);

      // Wait until the worker has handled the delayed signal before releasing the fresh reply.
      const handled = await vi.waitFor(
        async () => {
          const events = (await handle.fetchHistory()).events?.slice(before) ?? [];
          const received = events.findIndex(
            (event) => event.workflowExecutionSignaledEventAttributes,
          );
          expect(received).toBeGreaterThanOrEqual(0);
          expect(
            events.slice(received + 1).some((event) => event.workflowTaskCompletedEventAttributes),
          ).toBe(true);
          return events;
        },
        { timeout: 5000 },
      );
      expect(handled.some((event) => event.activityTaskCancelRequestedEventAttributes)).toBe(false);
      expect(
        handled.find((event) => event.workflowExecutionSignaledEventAttributes)
          ?.workflowExecutionSignaledEventAttributes?.signalName,
      ).toBe("wake");
      expect(signal.aborted).toBe(false);
    } finally {
      deliver.resolve();
      reply.resolve(answer("Fresh."));
    }
    expect((await s.settled(id)).messages.at(-1)?.text).toBe("Fresh.");
    expect(s.fetchModel).toHaveBeenCalledTimes(2);
  },
);

it(
  "stops every member's running work when workspace consent is withdrawn",
  { timeout: 30_000 },
  async ({ scenario: s }) => {
    const requests: Array<AbortSignal | null | undefined> = [];
    s.fetchModel.mockImplementationOnce(held(requests)).mockResolvedValue(answer("Late."));
    const id = await s.create();
    await s.begin(id, "Think.");
    await vi.waitFor(() => expect(s.fetchModel).toHaveBeenCalledTimes(1));

    // The administrator, not the chat's owner, withdraws consent.
    expect((await s.command({ action: "set_consent", enabled: false }, s.admin)).status).toBe(200);

    await vi.waitFor(() => expect(requests[0]?.aborted).toBe(true), {
      timeout: 10_000,
      interval: 50,
    });
    await s.closed(id);
    expect(s.fetchModel).toHaveBeenCalledTimes(1);
    expect((await s.open(id)).status).toBe("stopped");
    expect(await s.driver.store.needingWork(100)).toEqual([]);
    expect((await s.command({ action: "set_consent", enabled: true }, s.admin)).status).toBe(200);
    await s.reconcile();
    expect(s.fetchModel).toHaveBeenCalledTimes(1);
    expect((await s.open(id)).status).toBe("stopped");
  },
);

it(
  "resumes an authorized turn when worker shutdown aborts the provider request",
  { timeout: 60_000 },
  async ({ scenario: s, database }) => {
    const requests: AbortSignal[] = [];
    s.fetchModel.mockImplementationOnce(held(requests)).mockResolvedValue(answer("Resumed."));
    const id = await s.create();
    await s.begin(id, "Think.");
    await vi.waitFor(() => expect(requests).toHaveLength(1));

    await s.restartWorker(async () => {
      expect(requests[0]?.aborted).toBe(true);
      expect((await s.open(id)).status).toBe("running");
    });

    const done = await s.settled(id);
    expect(done.status).toBe("completed");
    expect(done.messages.at(-1)?.text).toBe("Resumed.");
    expect(s.fetchModel).toHaveBeenCalledTimes(2);
    const { rows } = await database.client.query(
      "select turn_number, outcome from ai_provider_attempts where conversation_id = $1 order by started_at",
      [id],
    );
    expect(rows).toEqual([
      { turn_number: 1, outcome: "cancelled" },
      { turn_number: 1, outcome: "succeeded" },
    ]);
    await s.closed(id);
  },
);

it(
  "resumes a turn after the worker restarts mid-step",
  { timeout: 60_000 },
  async ({ scenario: s, database }) => {
    s.fetchModel
      .mockImplementationOnce(() => new Promise<Response>(() => {}))
      .mockResolvedValue(answer("Resumed."));
    const id = await s.create();
    await s.begin(id, "Think.");
    await vi.waitFor(() => expect(s.fetchModel).toHaveBeenCalledTimes(1));

    await s.restartWorker(async () => {
      // The abandoned model attempt holds a two-minute lease; let it lapse as time would.
      await database.client.query(
        "update assistant_conversations set model_attempt_until = 0 where id = $1",
        [id],
      );
    });

    const done = await s.settled(id);
    expect(done.messages.at(-1)?.text).toBe("Resumed.");
    await s.closed(id);
  },
);

it(
  "recovers a missed start when reconciliation wakes running conversations",
  { timeout: 30_000 },
  async ({ scenario: s }) => {
    s.fetchModel.mockResolvedValue(answer("Recovered."));
    const id = await s.create();
    // The request committed, but its wake never reached Temporal.
    expect(await s.driver.turns.start(actor, workspaceSlug, id, { message: "Go." })).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await s.open(id)).status).toBe("running");
    expect(s.fetchModel).not.toHaveBeenCalled();

    await s.reconcile();

    expect((await s.settled(id)).messages.at(-1)?.text).toBe("Recovered.");
    await s.closed(id);
  },
);

it(
  "recovers a missed start when a reader opens the conversation stream",
  { timeout: 30_000 },
  async ({ scenario: s }) => {
    s.fetchModel.mockResolvedValue(answer("Recovered."));
    const id = await s.create();
    // The request committed, but its wake never reached Temporal.
    expect(await s.driver.turns.start(actor, workspaceSlug, id, { message: "Go." })).toBeTruthy();
    expect((await s.open(id)).status).toBe("running");
    expect(s.fetchModel).not.toHaveBeenCalled();

    const response = await s.command(
      { action: "watch", id },
      actor,
      workspaceSlug,
      AbortSignal.timeout(15_000),
    );
    expect(response.headers.get("Content-Type")).toBe("text/event-stream");
    const conversationEvent = "event: conversation\ndata: ";
    const updates = (await response.text())
      .split("\n\n")
      .filter((event) => event.startsWith(conversationEvent))
      .map((event) => snapshot.parse(JSON.parse(event.slice(conversationEvent.length))));

    expect(updates.at(0)?.status).toBe("running");
    expect(updates.at(-1)?.status).toBe("completed");
    expect(updates.at(-1)?.messages.at(-1)).toEqual({ role: "assistant", text: "Recovered." });
    await s.closed(id);
    expect(s.fetchModel).toHaveBeenCalledTimes(1);
  },
);

it("runs at most four turns at once", { timeout: 60_000 }, async ({ scenario: s }) => {
  let active = 0;
  let busiest = 0;
  const gate = deferred<void>();
  s.fetchModel.mockImplementation(async () => {
    active += 1;
    busiest = Math.max(busiest, active);
    await gate.promise;
    active -= 1;
    return answer("Done.");
  });
  // One person can run one conversation, and one workspace can send two calls at once. Six
  // people across three workspaces leave the worker's four-at-once cap as the limit.
  await s.database.client.query(
    `insert into app_users (id, name, clerk_user_id) values
      ('ada','Ada','ada'), ('bea','Bea','bea'), ('cedar-one','Cedar','cedar-one'), ('cleo','Cleo','cleo')
     on conflict (id) do nothing`,
  );
  await s.database.client.query(
    `insert into organizations (id, name, slug) values ('cedar','Cedar Foundation','cedar')
     on conflict (id) do nothing`,
  );
  await s.database.client.query(
    `insert into memberships (organization_id, user_id, email, role) values
      ('alder','ada','ada@example.test','program_manager'),
      ('birch','bea','bea@example.test','program_manager'),
      ('cedar','cedar-one','cedar@example.test','program_manager'),
      ('cedar','cleo','cleo@example.test','program_manager')
     on conflict do nothing`,
  );
  await s.database.client.query(
    `insert into assistant_consents (organization_id, granted_by) values
      ('birch', 'bea'), ('cedar', 'cedar-one')
     on conflict do nothing`,
  );
  const people = [
    { userId: "dana", slug: "alder" },
    { userId: "ada", slug: "alder" },
    { userId: "birch-manager", slug: "birch" },
    { userId: "bea", slug: "birch" },
    { userId: "cedar-one", slug: "cedar" },
    { userId: "cleo", slug: "cedar" },
  ];
  const ids = [];
  for (const person of people) {
    const created = await s.command({ action: "create" }, person, person.slug);
    expect(created.status).toBe(201);
    ids.push({ ...person, id: snapshot.parse(await created.json()).id });
  }
  for (const item of ids) {
    expect(
      (await s.command({ action: "start", id: item.id, message: "Think." }, item, item.slug))
        .status,
    ).toBe(202);
  }

  await vi.waitFor(() => expect(active).toBe(assistantTurnConcurrency), { timeout: 15_000 });
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(active).toBe(assistantTurnConcurrency);
  expect(s.fetchModel).toHaveBeenCalledTimes(assistantTurnConcurrency);

  gate.resolve();
  for (const item of ids) {
    await vi.waitFor(
      async () => {
        const opened = await s.command({ action: "open", id: item.id }, item, item.slug);
        expect(snapshot.parse(await opened.json()).status).toBe("completed");
      },
      { timeout: 15_000, interval: 50 },
    );
    await s.closed(item.id);
  }
  expect(busiest).toBe(assistantTurnConcurrency);
});

it(
  "gives up after repeated failures and leaves the conversation to reconciliation",
  { timeout: 30_000 },
  async ({ scenario: s }) => {
    s.advance.mockRejectedValue(new Error("The database is down."));
    const id = await s.create();
    await s.driver.turns.start(actor, workspaceSlug, id, { message: "Go." });

    await s.background.wakeAssistantConversation({
      userId: actor.userId,
      workspaceSlug,
      conversationId: id,
    });

    await s.closed(id);
    expect(await s.open(id)).toMatchObject({ status: "running" });
    s.advance.mockReset();
    s.fetchModel.mockResolvedValue(answer("Back."));
    await s.reconcile();
    expect((await s.settled(id)).messages.at(-1)?.text).toBe("Back.");
  },
);

/** The conversation's invitation action, once it has reached `status`. */
const actionIn = async (
  s: { open: (id: string) => Promise<z.infer<typeof snapshot>> },
  id: string,
  status: string,
) =>
  vi.waitFor(
    async () => {
      const action = (await s.open(id)).groups[0]?.actions[0];
      expect(action?.status).toBe(status);
      return action;
    },
    { timeout: 15_000, interval: 50 },
  );

const invitation = (s: { applicationId: string; requestId: string }) =>
  calls([
    "invite_reviewer",
    {
      applicationId: s.applicationId,
      requestId: s.requestId,
      commandId: randomUUID(),
      dueDate: null,
    },
  ]);

it(
  "records an invitation that is sent after Stop, and finishes once it has",
  { timeout: 30_000 },
  async ({ scenario: s }) => {
    s.fetchModel.mockResolvedValueOnce(invitation(s));
    const id = await s.create();
    await s.begin(id, "Invite Sam.");
    const [group] = (await s.settled(id)).groups;
    assert(group);
    s.mail.hold = true;
    expect(
      (
        await s.command({
          action: "approve",
          id,
          previewId: group.id,
          actionIds: group.actions.map((action) => action.id),
        })
      ).status,
    ).toBe(202);
    await actionIn(s, id, "delivering");

    expect((await s.command({ action: "stop", id })).status).toBe(200);
    expect((await s.open(id)).status).toBe("stopped");
    // The workflow stays up only to settle the delivery: it makes no model call.
    expect(await s.status(id)).toBe("RUNNING");

    await s.release();
    await actionIn(s, id, "succeeded");
    expect((await s.open(id)).status).toBe("stopped");
    expect(s.delivered).toEqual(["sam@example.test"]);
    await s.closed(id);
    expect(s.fetchModel).toHaveBeenCalledTimes(1);
  },
);

it(
  "recovers a stopped invitation after a later turn completes and its workflow exits",
  { timeout: 45_000 },
  async ({ scenario: s }) => {
    s.fetchModel.mockResolvedValueOnce(invitation(s)).mockImplementationOnce(cited("Done."));
    const id = await s.create();
    await s.begin(id, "Invite Sam.");
    const [group] = (await s.settled(id)).groups;
    assert(group);
    s.mail.hold = true;
    expect(
      (
        await s.command({
          action: "approve",
          id,
          previewId: group.id,
          actionIds: group.actions.map((action) => action.id),
        })
      ).status,
    ).toBe(202);
    await actionIn(s, id, "delivering");
    expect((await s.command({ action: "stop", id })).status).toBe(200);
    await s.begin(id, "Wrap up.");
    expect((await s.settled(id)).status).toBe("completed");

    s.advance.mockRejectedValue(new Error("The database is down."));
    await s.closed(id);
    await s.release();
    s.advance.mockReset();
    await s.reconcile();

    await actionIn(s, id, "succeeded");
    await s.closed(id);
    expect((await s.open(id)).status).toBe("completed");
    expect(s.delivered).toEqual(["sam@example.test"]);
    expect(s.fetchModel).toHaveBeenCalledTimes(2);
  },
);

it(
  "records an invitation that fails after Stop and lets the chat retry it",
  { timeout: 30_000 },
  async ({ scenario: s }) => {
    s.fetchModel.mockResolvedValueOnce(invitation(s));
    const id = await s.create();
    await s.begin(id, "Invite Sam.");
    const [group] = (await s.settled(id)).groups;
    assert(group);
    s.mail.hold = true;
    s.mail.failing = true;
    expect(
      (
        await s.command({
          action: "approve",
          id,
          previewId: group.id,
          actionIds: group.actions.map((action) => action.id),
        })
      ).status,
    ).toBe(202);
    await actionIn(s, id, "delivering");
    expect((await s.command({ action: "stop", id })).status).toBe(200);

    await s.release();
    const failed = await actionIn(s, id, "failed");
    assert(failed);
    expect((await s.open(id)).status).toBe("stopped");
    await s.closed(id);
    expect(s.delivered).toEqual([]);

    s.mail.failing = false;
    // Stop ended assistant work: the retry only resends the email and the chat stays stopped.
    expect(
      (await s.command({ action: "retry", id, previewId: group.id, actionId: failed.id })).status,
    ).toBe(202);
    await actionIn(s, id, "succeeded");
    expect((await s.open(id)).status).toBe("stopped");
    expect(s.delivered).toEqual(["sam@example.test"]);
    await s.closed(id);
    expect(s.fetchModel).toHaveBeenCalledTimes(1);
  },
);

/** An approved AI review run under way in the worker, its provider request held until the test lets it go. */
const runningAiReview = async (
  s: {
    applicationId: string;
    aiReview: { provider: (request: AiReviewerRequest) => Promise<unknown> };
    fetchModel: {
      mockResolvedValueOnce: (response: Response) => unknown;
      mockResolvedValue: (response: Response) => unknown;
    };
    create: () => Promise<string>;
    begin: (id: string, message: string) => Promise<void>;
    settled: (id: string) => Promise<z.infer<typeof snapshot>>;
    command: (input: AssistantCommand) => Promise<Response>;
  },
  honorsStop: boolean,
) => {
  const requests: Array<AbortSignal | undefined> = [];
  const answer_ = deferred<void>();
  s.aiReview.provider = async (request) => {
    requests.push(request.signal);
    await new Promise<void>((resolve, reject) => {
      void answer_.promise.then(resolve);
      if (honorsStop) {
        request.signal?.addEventListener("abort", () => reject(new Error("The run was stopped.")));
      }
    });
    return reviewReply(request);
  };
  s.fetchModel.mockResolvedValueOnce(calls(["run_ai_review", { applicationId: s.applicationId }]));
  const id = await s.create();
  await s.begin(id, "Run an AI review of this application.");
  const waiting = await s.settled(id);
  expect(waiting.status).toBe("awaiting_approval");
  const [group] = waiting.groups;
  assert(group);
  s.fetchModel.mockResolvedValue(answer("The AI review was stopped."));
  expect(
    (
      await s.command({
        action: "approve",
        id,
        previewId: group.id,
        actionIds: group.actions.map((action) => action.id),
      })
    ).status,
  ).toBe(202);
  await vi.waitFor(() => expect(requests).toHaveLength(1), { timeout: 15_000, interval: 50 });
  expect(requests[0]?.aborted).toBe(false);
  return { id, requests, answered: answer_ };
};

it(
  "aborts the provider request of a slow AI review and saves nothing when the turn is stopped in the worker",
  { timeout: 40_000 },
  async ({ scenario: s, database }) => {
    const { id, requests } = await runningAiReview(s, true);

    expect((await s.command({ action: "stop", id })).status).toBe(200);

    // The web process holds no request: the workflow cancels the activity, which aborts it.
    await vi.waitFor(() => expect(requests[0]?.aborted).toBe(true), {
      timeout: 10_000,
      interval: 50,
    });
    await s.closed(id);
    const stopped = await s.open(id);
    expect(stopped.status).toBe("stopped");
    expect(stopped.groups[0]?.actions[0]?.status).toBe("stopped");
    expect((await database.client.query("select id from ai_reviews")).rows).toEqual([]);
    const {
      rows: [run],
    } = await database.client.query<{ id: string }>("select run_id as id from ai_review_runs");
    assert(run);
    await expect(
      s.client().workflow.getHandle(`ai-review:alder:${run.id}`).result(),
    ).resolves.toBeUndefined();
    expect(s.fetchModel).toHaveBeenCalledTimes(1);
  },
);

it(
  "cancels the review durably when the conversation worker can no longer advance",
  { timeout: 40_000 },
  async ({ scenario: s, database }) => {
    const { id, requests, answered } = await runningAiReview(s, false);
    s.advance.mockRejectedValue(new Error("The conversation worker is down."));
    expect((await s.command({ action: "stop", id })).status).toBe(200);
    await vi.waitFor(() => expect(requests[0]?.aborted).toBe(true), { timeout: 10_000 });
    answered.resolve();
    await s.reconcile();
    expect((await database.client.query("select state from ai_review_runs")).rows).toEqual([
      { state: "cancelled" },
    ]);
    expect((await s.open(id)).groups[0]?.actions[0]?.status).toBe("stopped");
    expect(requests).toHaveLength(1);
  },
);

it(
  "saves nothing when the provider answers after Stop reached the worker, even if it ignores the abort",
  { timeout: 40_000 },
  async ({ scenario: s, database }) => {
    const { id, requests, answered } = await runningAiReview(s, false);

    const [call] = s.executeReviewRun.mock.calls;
    const [attempt] = s.executeReviewRun.mock.results;
    assert(call && attempt?.type === "return");
    const [work] = call;
    const review = s.client().workflow.getHandle(`ai-review:${work.organizationId}:${work.runId}`);
    try {
      expect((await s.command({ action: "stop", id })).status).toBe(200);
      await vi.waitFor(() => expect(requests[0]?.aborted).toBe(true), {
        timeout: 10_000,
        interval: 50,
      });
      await s.closed(id);
      expect((await review.describe()).status.name).toBe("RUNNING");
    } finally {
      // The late provider reply must reach the activity's final save check before inspecting rows.
      answered.resolve();
      await attempt.value;
    }
    await review.result();

    expect((await database.client.query("select state from ai_review_runs")).rows).toEqual([
      { state: "cancelled" },
    ]);
    expect((await s.open(id)).groups[0]?.actions[0]?.status).toBe("stopped");
    expect((await database.client.query("select id from ai_reviews")).rows).toEqual([]);
  },
);

it(
  "dispatches an accepted review after a missed handoff and converges repeated reconciliation on one provider attempt",
  { timeout: 40_000 },
  async ({ runtime, scenario: s }) => {
    const review = vi.fn(async (input: AiReviewerRequest) => reviewReply(input));
    s.aiReview.provider = review;
    const services = createReviewService({
      database: (operation) => withDatabase(runtime, operation),
      reviewer: { provider: "OpenAI", model: "scripted" },
    });
    const work = { workspaceSlug, publicId: s.applicationId, runId: randomUUID() };
    const accepted = await services.startAiReviewRun(actor, work);
    expect(accepted).toMatchObject({ status: "ok", run: { state: "queued" } });
    expect(review).not.toHaveBeenCalled();
    await Promise.all([s.reconcile(), s.reconcile()]);
    await vi.waitFor(
      async () =>
        expect(await services.getAiReviewRun(actor, work)).toMatchObject({
          status: "ok",
          run: { state: "saved", runId: work.runId },
        }),
      { timeout: 15_000 },
    );
    expect(review).toHaveBeenCalledTimes(1);
    const execution = s.client().workflow.getHandle(`ai-review:alder:${work.runId}`);
    await execution.result();
    const history = await execution.fetchHistory();
    const scheduled = history.events?.flatMap(({ activityTaskScheduledEventAttributes: task }) =>
      task ? [{ activity: task.activityType?.name, queue: task.taskQueue?.name }] : [],
    );
    expect(scheduled).toEqual([
      { activity: "executeReviewRun", queue: s.queues.turns },
      { activity: "settleInterruptedReviewRun", queue: s.queues.main },
    ]);
  },
);

it.for(["released", "cancelled"] as const)(
  "handles a %s outcome while an AI review is waiting for a provider slot",
  { timeout: 40_000 },
  async (outcome, { runtime, scenario: s, database }) => {
    const review = vi.fn(async (input: AiReviewerRequest) => reviewReply(input));
    s.aiReview.provider = review;
    const service = createReviewService({
      database: (operation) => withDatabase(runtime, operation),
      reviewer: { provider: "OpenAI", model: "scripted" },
      startReviewWork: s.background.startReviewWork,
      stopReviewWork: s.background.stopReviewWork,
    });
    const work = { organizationId: "alder", runId: randomUUID() };
    const request = { workspaceSlug, publicId: s.applicationId, runId: work.runId };
    await database.client.query(
      `insert into provider_admissions (organization_id, user_id, kind, started_at)
       select $1, $2, 'assistant_step', statement_timestamp() from generate_series(1, $3::int)`,
      [work.organizationId, actor.userId, providerAdmissionLimits.inFlight],
    );
    expect(await service.startAiReviewRun(actor, request)).toMatchObject({
      status: "ok",
      run: { state: "queued" },
    });

    const execution = s.client().workflow.getHandle(aiReviewRunWorkflowId(work));
    await vi.waitFor(
      async () => {
        const history = await execution.fetchHistory();
        expect(history.events?.some((event) => event.timerStartedEventAttributes)).toBe(true);
      },
      { timeout: 10_000, interval: 50 },
    );
    expect(await service.getAiReviewRun(actor, request)).toMatchObject({
      run: { state: "queued" },
    });
    expect(review).not.toHaveBeenCalled();

    if (outcome === "cancelled") {
      expect(await service.cancelAiReviewRun(actor, request)).toMatchObject({
        run: { state: "cancelled" },
      });
    } else {
      await database.client.query(
        "update provider_admissions set finished_at = statement_timestamp() where kind = 'assistant_step'",
      );
    }
    await execution.result();
    expect(await service.getAiReviewRun(actor, request)).toMatchObject({
      run: { state: outcome === "released" ? "saved" : "cancelled" },
    });
    expect(review).toHaveBeenCalledTimes(outcome === "released" ? 1 : 0);
    if (outcome === "cancelled") {
      const history = await execution.fetchHistory();
      expect(history.events?.some((event) => event.timerCanceledEventAttributes)).toBe(true);
    }
  },
);
