import { z } from "zod";

import { reviewerDeliverySchema } from "@merit/reviews/api";

export const workspaceDependencyKinds = ["membership", "grants", "reviewer", "team"] as const;

/** Assignment states that preserve an active reviewer dependency of a conversation. */
export const activeAssignmentStatuses = ["invited", "accepted", "submitted"] as const;

export const assistantDependencySchema = z.union([
  z.strictObject({ kind: z.enum(workspaceDependencyKinds) }),
  z.strictObject({
    kind: z.literal("assignment"),
    assignmentId: z.uuid(),
    evidence: z.boolean(),
    active: z.literal(true).optional(),
  }),
]);
export const assistantCitationSchema = z.strictObject({
  kind: z.string(),
  recordId: z.string(),
  version: z.string(),
  label: z.string(),
});
const targetSchema = z.strictObject({
  kind: z.string(),
  id: z.string(),
  label: z.string(),
  version: z.string(),
});
export const assistantPreviewSchema = z.strictObject({
  deliveryMode: z.literal("simulated").optional(),
  name: z.string(),
  input: z.record(z.string(), z.unknown()),
  targets: z.array(
    z.union([
      targetSchema,
      z.strictObject({
        kind: z.enum(["application", "round"]),
        requestId: z.uuid(),
        label: z.string(),
        version: z.literal("proposed"),
      }),
    ]),
  ),
  effects: z.array(z.string()),
  changes: z.record(z.string(), z.unknown()).optional(),
});

export type AssistantDependency = z.infer<typeof assistantDependencySchema>;

export type AssistantCitation = z.infer<typeof assistantCitationSchema>;

export type AssistantPreview = z.infer<typeof assistantPreviewSchema>;

export type AssistantReceipt = {
  result: Record<string, unknown> & { status: string };
  dependencies: AssistantDependency[];
  citations: AssistantCitation[];
};

export const deliveryTicketSchema = reviewerDeliverySchema;

export type DeliveryTicket = z.infer<typeof deliveryTicketSchema>;

/** The receipt is business evidence. The kind tells the turn how to proceed with its approval. */
export type AssistantExecution = AssistantReceipt &
  (
    | { kind: "completed" }
    | { kind: "failed"; retry?: AssistantPreview }
    | { kind: "stale"; retry?: AssistantPreview }
    | { kind: "stopped" }
    | { kind: "reviewing" }
    | { kind: "delivering"; delivery: DeliveryTicket }
  );

export type AssistantReviewOutcome =
  | Extract<AssistantExecution, { kind: "completed" | "stopped" | "failed" }>
  | (AssistantReceipt & { kind: "pending" });

/** For an ordinary failed write, Retry needs a new approval. A failed read has no retry preview. */
export const executionReceipt = (
  observation: AssistantReceipt,
  approved?: AssistantPreview,
): AssistantExecution => {
  switch (observation.result.status) {
    case "ok":
      return { ...observation, kind: "completed" };
    case "stale":
    case "conflict":
      return { ...observation, result: { ...observation.result, status: "stale" }, kind: "stale" };
    default:
      return { ...observation, kind: "failed", retry: approved };
  }
};

export type AssistantPreviewSource = "model" | "refresh" | "retry";

export type AssistantCatalog = {
  list(): Promise<
    { name: string; description: string; inputSchema: Record<string, unknown>; write: boolean }[]
  >;
  permits(dependencies: AssistantDependency[]): Promise<boolean>;
  read(name: string, input: Record<string, unknown>): Promise<AssistantReceipt>;
  /**
   * A stale refresh preserves the approved identity. Retrying failed work requests a fresh
   * approval. Model input may never choose the identity of a review run.
   */
  preview(
    name: string,
    input: Record<string, unknown>,
    source?: AssistantPreviewSource,
  ): Promise<AssistantReceipt & { preview?: AssistantPreview }>;
  execute(preview: AssistantPreview): Promise<AssistantExecution>;
  /**
   * Observe the exact review requested by this approval.
   * A missing run settles as stopped when the actor still has grants access.
   * Losing access leaves the outcome unknown so a later observation can settle it.
   */
  readReviewOutcome(approved: AssistantPreview): Promise<AssistantReviewOutcome | undefined>;
  /** Cancel the approved run and return its outcome, including a save that won the race. */
  cancelReviewOutcome(approved: AssistantPreview): Promise<AssistantReviewOutcome | undefined>;
};
