import type { Database } from "@merit/db";
import { assignmentScope, readScoped } from "@merit/organizations/transactions";
import type { StartOutcome } from "@merit/workflows";
import { waitForOutcome, type OutcomeWait } from "@merit/workflows/outcome";

import type { ReviewerDelivery, ReviewerMessage } from "../../api/reviewer";
import {
  finishReviewerMessage,
  resetFailedReviewerMessage,
} from "../persistence/commands/reviewer";
import {
  canReceiveSubmissionNotice,
  latestReviewerMessage,
  listPendingReviewerMessages,
  readDeliveryRecord,
  reviewerMessageActor,
} from "../persistence/reviewer-records";

/**
 * The committed delivery identifiers and acting member at handoff. Activities resolve the
 * current actor again, since a manager can retry a message while its first run is open.
 */
export type ReviewerMessageWork = ReviewerDelivery & { userId: string };

/**
 * The delivery token read before an attempt. A later failure may record only that attempt.
 * Histories started before that read omit it, and their failure still uses the current token.
 */
export type ReviewerMessageAttempt = ReviewerMessageWork & { deliveryToken?: string };

/** Durations in milliseconds. Tests inject short ones through the workflow input. */
export type ReviewerMessageTiming = {
  /** Each send attempt. */
  attemptTimeoutMs: number;
  /** Automatic attempts stop this long after the first. */
  windowMs: number;
  initialIntervalMs: number;
  maximumIntervalMs: number;
};

/** What the workflow starts with: identifiers and timings only. */
export type ReviewerMessageInput = ReviewerMessageWork & {
  timing?: Partial<ReviewerMessageTiming>;
};

/** The workflow ID of a reviewer message: starting the same message twice cannot duplicate it. */
export const reviewerMessageWorkflowId = (messageId: string) => `reviewer-message:${messageId}`;

type Status = "pending" | "sent" | "failed";

/** What one delivery attempt needs to send and record the message. */
export type ReviewerMessageActivityDependencies = {
  database: <T>(operation: (db: Database) => Promise<T>) => Promise<T>;
  send: (message: ReviewerMessage) => Promise<void>;
  reviewerUrl: (slug: string, id: string) => string;
  managerUrl: (slug: string, applicationId: string) => string;
};

export type ReviewerDeliveryDependencies = {
  database: <T>(operation: (db: Database) => Promise<T>) => Promise<T>;
  /**
   * Start the delivery workflow for a committed message, again if its last run closed: a manual
   * retry of a failed message runs under the same ID. Starting what already runs is a no-op, and
   * a failure to start is reported by the implementation and never thrown: the commit stands and
   * reconciliation starts the work later. It answers whether the work runs or ran, so a request
   * does not wait for a workflow that never started.
   */
  start: (work: ReviewerMessageWork) => Promise<boolean>;
  /** How long a request waits for the first outcome. Tests inject short durations. */
  wait?: OutcomeWait;
  /** Return the message to a caller that must checkpoint it before dispatch. */
  deferDelivery?: boolean;
  /** Reports a failed outcome read after the commit; the request still answers. */
  onOutcomeError?: () => void;
};

/** The records a delivery decision reads, under the acting member's current access. */
const readMemberDelivery = (
  db: Database,
  userId: string,
  assignmentId: string,
  kind: ReviewerMessage["kind"],
  {
    workspaceSlug,
    checkSubmissionRecipient = false,
  }: { workspaceSlug?: string; checkSubmissionRecipient?: boolean } = {},
) =>
  readScoped(db, assignmentScope(userId, assignmentId, workspaceSlug), async (tx) => {
    const message = await latestReviewerMessage(tx, assignmentId, kind);
    const record =
      message &&
      (await readDeliveryRecord(tx, assignmentId, userId, message.deliveryManagerUserId));
    const recipientAllowed =
      checkSubmissionRecipient && record && message?.status === "pending"
        ? await canReceiveSubmissionNotice(tx, record.assignment)
        : true;
    return { record, message, recipientAllowed };
  });

const readDelivery = (
  database: ReviewerDeliveryDependencies["database"],
  userId: string,
  assignmentId: string,
  kind: ReviewerMessage["kind"],
  workspaceSlug?: string,
) => database((db) => readMemberDelivery(db, userId, assignmentId, kind, { workspaceSlug }));

// A manual retry can change the acting manager while the same Temporal run is still open.
// Discovery and every activity obtain the current actor from the committed message.
const readWorkerDelivery = (
  database: ReviewerDeliveryDependencies["database"],
  work: ReviewerMessageWork,
  { checkSubmissionRecipient }: { checkSubmissionRecipient?: boolean } = {},
) =>
  database(async (db) => {
    const userId = await reviewerMessageActor(db, work.messageId);
    return userId
      ? readMemberDelivery(db, userId, work.assignmentId, work.kind, { checkSubmissionRecipient })
      : { record: undefined, message: undefined, recipientAllowed: false };
  });

type Delivery = Awaited<ReturnType<typeof readDelivery>>;

/** Whether this message can still be delivered, and what that decision rests on. */
const deliverable = ({ record, message }: Delivery, kind: ReviewerMessage["kind"]) => {
  if (!record || !message) {
    return undefined;
  }
  if (
    kind === "invitation" &&
    message.status !== "sent" &&
    (record.assignment.status !== "invited" || record.assignment.expiresAt <= new Date())
  ) {
    return undefined;
  }
  return { record, message };
};

/**
 * Start a committed message's workflow and briefly wait for its first outcome. A caller
 * controlling the transaction instead gets the message to checkpoint and dispatch after commit.
 */
export const requestReviewerDelivery = async (
  dependencies: ReviewerDeliveryDependencies,
  userId: string,
  id: string,
  kind: ReviewerMessage["kind"],
  {
    workspaceSlug,
    submissionCommandId,
  }: {
    workspaceSlug?: string;
    submissionCommandId?: string;
  } = {},
): Promise<ReviewerDelivery | undefined> => {
  const current = await readDelivery(dependencies.database, userId, id, kind, workspaceSlug);
  const found = deliverable(current, kind);
  if (!found || found.message.status === "sent") {
    return undefined;
  }
  const { message } = found;
  if (
    submissionCommandId &&
    (message.id !== submissionCommandId.toLowerCase() || message.status !== "pending")
  ) {
    return undefined;
  }
  const delivery = { assignmentId: id, kind, messageId: message.id };
  if (dependencies.deferDelivery) {
    return delivery;
  }
  if (!(await dependencies.start({ ...delivery, userId }))) {
    return undefined;
  }

  // A failed message is retried in place, so only a send counts as the new outcome.
  const settled = (status: Status) =>
    message.status === "failed" ? status === "sent" : status !== "pending";

  // The message is committed and the workflow delivers it: a failing read must not fail the request.
  await waitForOutcome(async () => {
    const latest = await readDelivery(dependencies.database, userId, id, kind, workspaceSlug);
    if (!deliverable(latest, kind) || latest.message?.id !== message.id) {
      return "unavailable" as const;
    }
    return settled(latest.message.status) ? latest.message.status : undefined;
  }, dependencies.wait).catch(() => {
    dependencies.onOutcomeError?.();
  });
  return undefined;
};

/**
 * Where the exact committed message the assistant saved stands now, without waiting: the
 * assistant keeps its action `delivering` and asks again on a later step until the message is
 * `sent` or `failed`. A message still pending gets its workflow started, again if its last run
 * closed; one already recorded as `sent` or `failed` is never started, so a crash cannot send it
 * twice or retry it behind the assistant's own retry action. A newer message needs its own
 * approval.
 */
export const deliverCommittedReviewerMessage = async (
  dependencies: Pick<ReviewerDeliveryDependencies, "database" | "start">,
  userId: string,
  delivery: ReviewerDelivery,
): Promise<"sent" | "failed" | "unavailable" | "pending"> => {
  const current = await readDelivery(
    dependencies.database,
    userId,
    delivery.assignmentId,
    delivery.kind,
  );
  const found = deliverable(current, delivery.kind);
  if (!found || found.message.id !== delivery.messageId) {
    return "unavailable";
  }
  if (found.message.status !== "pending") {
    return found.message.status;
  }
  await dependencies.start({ ...delivery, userId });
  return "pending";
};

/**
 * One delivery attempt, run by the workflow's send activity. Everything is read again under the
 * member's current access, so a revoked invitation, a newer message, a lost membership or an
 * earlier success stops the work. A send failure throws, so the activity retries with backoff.
 */
const sendReviewerMessage = async (
  dependencies: ReviewerMessageActivityDependencies,
  work: ReviewerMessageWork,
): Promise<"sent" | "stopped"> => {
  const current = await readWorkerDelivery(dependencies.database, work, {
    checkSubmissionRecipient: work.kind === "submission",
  });
  const found = deliverable(current, work.kind);
  if (!found || found.message.id !== work.messageId) {
    return "stopped";
  }
  const { record, message } = found;
  if (message.status !== "pending") {
    // A failed message is retried by resetting it to pending first, so a run that finds it failed
    // or sent has nothing to send; a late or restarted run can never resend it behind a retry.
    return message.status === "sent" ? "sent" : "stopped";
  }
  if (!current.recipientAllowed) {
    await dependencies.database((db) =>
      finishReviewerMessage(db, message.id, message.deliveryToken, "failed"),
    );
    return "stopped";
  }
  await dependencies.send({
    id: message.id,
    to: message.recipient,
    kind: message.kind,
    organization: record.organization,
    title: record.title,
    applicant: record.applicant,
    reviewer: record.reviewer,
    manager: record.assignment.managerName,
    managerEmail: record.assignment.managerEmail,
    dueDate: record.assignment.dueDate,
    url:
      message.kind === "invitation"
        ? dependencies.reviewerUrl(record.slug, work.assignmentId)
        : dependencies.managerUrl(record.slug, record.assignment.caseId),
  });
  await dependencies.database((db) =>
    finishReviewerMessage(db, message.id, message.deliveryToken, "sent"),
  );
  return "sent";
};

/**
 * The token of the attempt that is about to send. The workflow keeps it and passes it to the
 * final failure, so a reclaim that rotates the token cannot be marked failed by the old attempt.
 */
const reviewerDeliveryToken = async (
  dependencies: Pick<ReviewerMessageActivityDependencies, "database">,
  work: ReviewerMessageWork,
): Promise<string | null> => {
  const current = await readWorkerDelivery(dependencies.database, work);
  const message = current.message;
  if (!current.record || !message || message.id !== work.messageId || message.status === "failed") {
    return null;
  }
  return message.deliveryToken;
};

/** Record the final failure after the retry window, unless the message was sent or replaced. */
const failReviewerMessage = async (
  dependencies: Pick<ReviewerMessageActivityDependencies, "database">,
  work: ReviewerMessageAttempt,
): Promise<"failed" | "sent" | "stopped"> => {
  const current = await readWorkerDelivery(dependencies.database, work);
  const message = current.message;
  if (!current.record || !message || message.id !== work.messageId) {
    return "stopped";
  }
  if (message.status === "sent") {
    return "sent";
  }
  // The token belongs to the attempt that failed. A reclaim leaves the replacement pending.
  // A run recorded before that token was captured fails the token that is current now.
  if (work.deliveryToken !== undefined && message.deliveryToken !== work.deliveryToken) {
    return "stopped";
  }
  const deliveryToken = work.deliveryToken ?? message.deliveryToken;
  await dependencies.database((db) =>
    finishReviewerMessage(db, message.id, deliveryToken, "failed"),
  );
  return "failed";
};

/**
 * The assistant's retry of a failed message it saved, in the retry's own transaction: the message
 * goes back to `pending` with a fresh delivery token, under the same ID, so its workflow delivers
 * it again. Nothing else makes a failed message deliverable.
 */
export const retryReviewerDelivery = async (db: Database, delivery: ReviewerDelivery) =>
  resetFailedReviewerMessage(db, delivery.messageId);

/** Whether a manager retried the message after its failure was recorded: it is pending again. */
const reviewerMessageRetried = async (
  dependencies: Pick<ReviewerMessageActivityDependencies, "database">,
  work: ReviewerMessageWork,
): Promise<boolean> => {
  const current = await readWorkerDelivery(dependencies.database, work);
  const found = deliverable(current, work.kind);
  return found?.message.id === work.messageId && found.message.status === "pending";
};

/** The activities the delivery workflow calls, bound to a database and an email sender. */
export const createReviewerMessageActivities = (
  dependencies: ReviewerMessageActivityDependencies,
) => ({
  reviewerDeliveryToken: (work: ReviewerMessageWork) => reviewerDeliveryToken(dependencies, work),
  sendReviewerMessage: (work: ReviewerMessageWork) => sendReviewerMessage(dependencies, work),
  failReviewerMessage: (work: ReviewerMessageAttempt) => failReviewerMessage(dependencies, work),
  reviewerMessageRetried: (work: ReviewerMessageWork) => reviewerMessageRetried(dependencies, work),
});

export type ReviewerMessageActivities = ReturnType<typeof createReviewerMessageActivities>;

/**
 * Hand committed pending messages to the worker across workspaces. A failed start leaves the
 * message discoverable on the next scan. Delivery activities record the eventual outcome.
 */
export const reconcileReviewerMessages = async ({
  database,
  start,
}: {
  database: ReviewerDeliveryDependencies["database"];
  start: (work: ReviewerMessageWork) => Promise<StartOutcome>;
}) => {
  const pageSize = 100;
  let after: string | undefined;
  let listed = 0;
  let started = 0;
  for (;;) {
    const page = await database((db) => listPendingReviewerMessages(db, pageSize, after));
    for (const { messageId, assignmentId, kind, userId } of page) {
      listed += 1;
      if ((await start({ messageId, assignmentId, kind, userId })) === "started") {
        started += 1;
      }
    }
    const last = page.at(-1);
    if (!last || page.length < pageSize) {
      return { listed, started };
    }
    after = last.messageId;
  }
};
