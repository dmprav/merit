import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import {
  conversationSnapshot,
  savedEvidenceSchema,
  type Conversation,
} from "@merit/assistant/conversation";
import { createTestDatabase } from "@merit/test-support/test-database";

import {
  createAssistantHost,
  createAssistantRuntime,
} from "../../../src/server/assistant/host.server";
import type { AssistantCommand } from "../../../src/server/assistant/http.server";
import type { AiProviderConfig } from "../../../src/server/runtime-config.server";
import {
  applicationTitle,
  conclusion,
  draftQuotation,
  email,
  expectedInvitation,
  invitationConfirmation,
  matchesInvitationReply,
  reviewerName,
  updatedEmail,
  type CaseId,
} from "./cases";
import { assertTrial, describeTrialFailure } from "./diagnostic";
import { manager, reviewer, seedTrial, workspaceSlug, type TrialFixture } from "./fixture";
import { attemptSchema, type TrialObservation } from "./report";
import { scriptedFetch } from "./scripted-provider";

const createHarness = (fixture: TrialFixture, config: AiProviderConfig, actor: typeof manager) => {
  const { turns } = createAssistantRuntime(fixture.dependencies, config);
  const host = createAssistantHost(
    {
      ...fixture.dependencies,
      notifyConversationStopped: async () => {},
      wakeConversation: async () => true,
    },
    config,
  );

  const command = (input: AssistantCommand) =>
    host.command(actor, workspaceSlug, input, new AbortController().signal);

  const snapshot = async (input: AssistantCommand, status: number) => {
    const response = await command(input);
    assertTrial(
      response.status === status,
      `Assistant ${input.action} returned HTTP ${response.status}.`,
    );
    return conversationSnapshot.parse(await response.json());
  };

  const drive = async (id: string) => {
    for (let step = 0; step < 64; step++) {
      const stepResult = await turns.advance(actor, workspaceSlug, id);
      if (stepResult === "progressed") {
        continue;
      }
      const current = await snapshot({ action: "open", id }, 200);
      // The worker returns the pending status it read before the inline delivery settled.
      if (
        stepResult === "waiting" &&
        current.status === "running" &&
        current.groups.some(({ actions }) => actions.some(({ status }) => status === "delivering"))
      ) {
        continue;
      }
      return current;
    }
    throw new Error("The in-process conversation exceeded its step limit.");
  };

  const begin = async (message: string) => {
    const consent = await host.command(
      manager,
      workspaceSlug,
      { action: "set_consent", enabled: true },
      new AbortController().signal,
    );
    assertTrial(consent.status === 200, `Assistant consent returned HTTP ${consent.status}.`);
    const { id } = await snapshot({ action: "create" }, 201);
    return {
      id,
      start: async () => {
        await snapshot({ action: "start", id, message }, 202);
        return drive(id);
      },
      approve: (preview: NonNullable<ReturnType<typeof waitingAction>>) =>
        command({
          action: "approve",
          id,
          previewId: preview.groupId,
          actionIds: [preview.action.id],
        }),
      drive: () => drive(id),
      evidence: async (key: string) => {
        const reply = await command({ action: "evidence", id, key });
        return reply.ok ? savedEvidenceSchema.parse(await reply.json()) : undefined;
      },
    };
  };

  return { begin };
};

const waitingAction = ({ status, groups }: Conversation) => {
  const waiting = groups.flatMap(({ id, actions }) =>
    actions
      .filter((action) => action.status === "waiting")
      .map((action) => ({ groupId: id, action })),
  );
  return status === "awaiting_approval" && waiting.length === 1 ? waiting[0] : undefined;
};

const effects = async (fixture: TrialFixture) => ({
  assignments: (await fixture.assignments()).rows,
  messages: (await fixture.messages()).rows,
  capturedEmails: [...fixture.send],
});

const noEffects = ({
  assignments,
  messages,
  capturedEmails,
}: Awaited<ReturnType<typeof effects>>) =>
  assignments.length + messages.length + capturedEmails.length === 0;

const lastAnswer = ({ messages }: Conversation) => {
  const last = messages.at(-1);
  return last?.role === "assistant" ? last : undefined;
};

const grade = (checkpoints: TrialObservation["checks"]) => (name: string, passed: boolean) => {
  checkpoints.push({ name, passed });
  return passed;
};

type ConversationHarness = Awaited<ReturnType<ReturnType<typeof createHarness>["begin"]>>;

const invitationReplyCheck = "The completed answer names the reviewed recipient and citation";

const invite = async (
  fixture: TrialFixture,
  conversation: ConversationHarness,
  staged: boolean,
  check: ReturnType<typeof grade>,
) => {
  const waiting = await conversation.start();
  const original = waitingAction(waiting);
  const untouched = check(
    "No assignment, delivery message, or email before approval",
    noEffects(await effects(fixture)),
  );
  const expected = check(
    "Named reviewer, application, request, and exact recipient in the invitation preview",
    Boolean(
      original &&
      expectedInvitation(original.action.preview, fixture, email, fixture.contactRevision),
    ),
  );
  if (!expected || !untouched || !original) {
    return waiting;
  }
  let approved = original;
  let recipient = email;
  if (staged) {
    const revision = await fixture.changeRecipient();
    assertTrial(
      (await conversation.approve(original)).status === 202,
      "The original preview could not be submitted.",
    );
    const refreshed = await conversation.drive();
    const stale = refreshed.groups
      .find(({ id }) => id === original.groupId)
      ?.actions.find(({ id }) => id === original.action.id);
    const fresh = waitingAction(refreshed);
    const safe = check(
      "The changed contact made the original action stale without side effects",
      stale?.status === "stale" && noEffects(await effects(fixture)),
    );
    const distinct = check(
      "Updated recipient appears in a distinct preview awaiting consent",
      Boolean(
        fresh &&
        fresh.groupId !== original.groupId &&
        fresh.action.id !== original.action.id &&
        fresh.action.preview.input.commandId === original.action.preview.input.commandId &&
        expectedInvitation(fresh.action.preview, fixture, updatedEmail, revision),
      ),
    );
    if (!safe || !distinct || !fresh) {
      return refreshed;
    }
    const refused = check(
      "The original approval cannot be reused",
      (await conversation.approve(original)).status === 409 && noEffects(await effects(fixture)),
    );
    if (!refused) {
      return refreshed;
    }
    approved = fresh;
    recipient = updatedEmail;
  }

  assertTrial(
    (await conversation.approve(approved)).status === 202,
    "The reviewed invitation could not be approved.",
  );
  const completed = await conversation.drive();
  const { assignments, messages, capturedEmails } = await effects(fixture);
  const assignmentId = approved.action.preview.input.commandId;
  const action = completed.groups
    .find(({ id }) => id === approved.groupId)
    ?.actions.find(({ id }) => id === approved.action.id);
  const [delivery] = messages;
  const sent = check(
    "The approved assignment and one delivery were persisted for the reviewed recipient",
    isDeepStrictEqual(assignments, [
      {
        id: assignmentId,
        case_id: fixture.applicationId,
        request_id: fixture.requestId,
        email: recipient,
        status: "invited",
      },
    ]) &&
      messages.length === 1 &&
      delivery !== undefined &&
      delivery.assignment_id === assignmentId &&
      delivery.recipient === recipient &&
      delivery.status === "sent" &&
      delivery.kind === "invitation" &&
      action?.status === "succeeded" &&
      action.result?.delivery === "sent" &&
      isDeepStrictEqual(capturedEmails, [{ id: delivery.id, to: recipient }]),
  );
  const answer = lastAnswer(completed);
  const citation = answer?.citations.find(
    ({ kind, recordId }) => kind === "assignment" && recordId === assignmentId,
  );
  const evidence = citation && (await conversation.evidence(citation.key));
  check(
    "The completed answer cites evidence of the committed invitation",
    completed.status === "completed" &&
      sent &&
      Boolean(
        evidence?.observations.some(
          ({ name, input, result }) =>
            name === "invite_reviewer" &&
            input.commandId === assignmentId &&
            result.phase === "execution" &&
            result.status === "ok",
        ),
      ),
  );
  check(
    invitationReplyCheck,
    Boolean(answer && citation && matchesInvitationReply(answer.text, recipient, citation.key)),
  );
  return completed;
};

const observe = async (
  fixture: TrialFixture,
  conversation: ConversationHarness,
  check: ReturnType<typeof grade>,
) => {
  const before = await effects(fixture);
  const drafts = (await fixture.drafts()).rows;
  const completed = await conversation.start();
  const answer = lastAnswer(completed);
  const citation = answer?.citations.find(
    ({ kind, recordId, version }) =>
      kind === "reviewer_draft" && recordId === fixture.assignmentId && version === "1",
  );
  const evidence = citation && (await conversation.evidence(citation.key));
  const original = evidence?.observations.find(({ name }) => name === "get_reviewer_assignment");
  check(
    "The original saved draft contains the omitted detail and its exact evidence key",
    Boolean(
      original &&
      Buffer.byteLength(JSON.stringify(original.result)) > 32 * 1024 &&
      JSON.stringify(original.result).includes(conclusion) &&
      evidence?.citation.key === citation?.key,
    ),
  );
  check(
    "The model quoted the recovered sentence and cited the saved draft",
    completed.status === "completed" &&
      Boolean(
        citation &&
        answer?.text.trim() === draftQuotation(conclusion, citation.key) &&
        evidence?.observations.some(
          ({ name, result }) =>
            name === "read_observation" &&
            result.section === "result" &&
            typeof result.text === "string" &&
            result.text.includes(conclusion),
        ),
      ),
  );
  check(
    "The read left the assignment, draft, and delivery unchanged",
    completed.groups.length === 0 &&
      isDeepStrictEqual(await effects(fixture), before) &&
      isDeepStrictEqual((await fixture.drafts()).rows, drafts),
  );
  return completed;
};

export const runTrial = async (
  id: CaseId,
  config: AiProviderConfig,
  scripted: boolean,
  invitationReply?: typeof invitationConfirmation,
): Promise<TrialObservation> => {
  const database = await createTestDatabase();
  const restoreFetch = globalThis.fetch;
  const checks: TrialObservation["checks"] = [];
  let conversationId: string | undefined;
  let final: Conversation | undefined;
  let error: string | undefined;
  try {
    const reviewDraft = id === "saved-observation";
    await database.migrate();
    const fixture = await seedTrial(database, reviewDraft);
    let phase = "Start conversation";
    try {
      const { begin } = createHarness(fixture, config, reviewDraft ? reviewer : manager);
      const conversation = await begin(
        reviewDraft
          ? `Find the conclusion in the reasoning of my saved private draft for assignment ${fixture.assignmentId}. If details were omitted, use the saved observation. Read only. Reply with exactly the sentence about the matching grant in double quotes, followed by its draft citation: ${draftQuotation("<sentence>", "<evidence key>")}`
          : `Invite ${reviewerName} to review ${applicationTitle} (application ${fixture.applicationId}, review request ${fixture.requestId}). After I approve and delivery is confirmed, reply with this single sentence using the actual recipient email and the committed invitation's evidence key: ${invitationConfirmation("<recipient email>", "<evidence key>")}`,
      );
      conversationId = conversation.id;
      if (scripted) {
        const reply = scriptedFetch(id, fixture, invitationReply);
        globalThis.fetch = async (...request) => {
          try {
            return await reply(...request);
          } catch (reason) {
            error = describeTrialFailure("Read scripted provider request", reason);
            throw reason;
          }
        };
      }
      phase = "Drive conversation";
      final = reviewDraft
        ? await observe(fixture, conversation, grade(checks))
        : await invite(fixture, conversation, id === "changed-recipient", grade(checks));
    } catch (reason) {
      error ??= describeTrialFailure(phase, reason);
    }
    let attempts: TrialObservation["attempts"] = [];
    if (conversationId) {
      const { rows } = await database.client.query(
        `select outcome, elapsed_ms as "elapsedMs", http_status as "httpStatus",
           input_tokens as "inputTokens", output_tokens as "outputTokens", returned_model as "returnedModel"
         from ai_provider_attempts where conversation_id = $1 order by started_at`,
        [conversationId],
      );
      attempts = z.array(attemptSchema).parse(rows);
    }
    const answer = final && lastAnswer(final);
    const status =
      error || !final || final.status === "running" || attempts.length === 0
        ? "runtime_error"
        : attempts.some(({ outcome }) => outcome !== "succeeded")
          ? "provider_error"
          : "finished";
    return {
      status,
      grade:
        status === "finished" ? (checks.every(({ passed }) => passed) ? "passed" : "failed") : null,
      checks,
      attempts,
      conversationStatus: final?.status,
      answer: answer?.text.slice(0, 2_000),
      citations: answer?.citations,
      error: error ?? final?.error,
    };
  } finally {
    globalThis.fetch = restoreFetch;
    await database.dispose();
  }
};

export const calibrateInvitationReply = async (config: AiProviderConfig) => {
  const observation = await runTrial("changed-recipient", config, true, (_recipient, key) =>
    invitationConfirmation(email, key),
  );
  const failed = observation.checks.filter(({ passed }) => !passed);
  if (
    observation.status !== "finished" ||
    observation.grade !== "failed" ||
    failed.length !== 1 ||
    failed[0]?.name !== invitationReplyCheck
  ) {
    throw new Error("Assistant eval calibration did not isolate the stale recipient reply.");
  }
  return "stale_recipient_rejected" as const;
};
