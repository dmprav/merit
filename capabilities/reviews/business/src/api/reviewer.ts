import { z } from "zod";

import type { encodeApplicationMaterial } from "@merit/applications/api";
import { auditPageInput } from "@merit/audit/api";
import { calendarDateSchema } from "@merit/dates";
import type { Actor } from "@merit/identity";
import { moneyInputTextSchema } from "@merit/money/input";
import { publicIdSchema } from "@merit/public-id";

import type { ReviewBasisComparison } from "../domain/basis";
import {
  reviewerDraftSchema,
  reviewerManagementActions,
  reviewerResponseActions,
  type ReviewerDraft,
  type ReviewerProblem,
  type ReviewerStatus,
  type ReviewerWorkAvailability,
} from "../domain/reviewer";
import { reviewIdSchema, type ReviewState } from "../domain/reviews";

export const reviewerListInput = z
  .strictObject({ workspaceSlug: z.string().min(1).max(80) })
  .optional();

export const reviewerAddressSchema = z.strictObject({
  assignmentId: z.uuid(),
  workspaceSlug: z.string().min(1).max(80).optional(),
});
export const reviewerApplicationSchema = z.strictObject({
  workspaceSlug: z.string().min(1).max(80),
  publicId: publicIdSchema,
});
const assignmentPaging = {
  after: z.uuid().optional(),
  limit: z.number().int().min(1).max(50).default(20),
};
export const reviewerAssignmentsPageInput = z.strictObject({
  workspaceSlug: reviewerApplicationSchema.shape.workspaceSlug.optional(),
  ...assignmentPaging,
});
export const applicationReviewersPageInput = reviewerApplicationSchema.extend(assignmentPaging);

export const inviteReviewerSchema = reviewerApplicationSchema.extend({
  commandId: z.uuid(),
  requestId: reviewIdSchema,
  dueDate: calendarDateSchema.nullable(),
});
export const manageReviewerSchema = reviewerApplicationSchema.extend({
  assignmentId: z.uuid(),
  commandId: z.uuid(),
  expectedRevision: z.number().int().nonnegative(),
  action: z.enum(reviewerManagementActions),
  note: z.string().trim().max(2000),
});
export const reviewerActionSchema = reviewerAddressSchema.extend({
  commandId: z.uuid(),
  expectedRevision: z.number().int().nonnegative(),
  action: z.enum(reviewerResponseActions),
  note: z.string().trim().max(2000),
});
export const saveReviewerDraftSchema = reviewerAddressSchema.extend({
  commandId: z.uuid(),
  expectedDraftRevision: z.number().int().nonnegative(),
  draft: reviewerDraftSchema.extend({ amount: moneyInputTextSchema.nullable() }),
});
export const submitReviewerSchema = reviewerAddressSchema.extend({
  commandId: z.uuid(),
  expectedDraftRevision: z.number().int().nonnegative(),
});

export type ReviewerSummary = {
  endedAt?: string | null;
  id: string;
  requestId: string;
  revision: number;
  status: ReviewerStatus;
  reviewer: string;
  hasSubmitted: boolean;
  email: string;
  applicationTitle: string;
  applicant: string;
  organization: string;
  workspaceSlug: string;
  dueDate: string | null;
  managerName: string;
  managerEmail: string;
  applicationVersion: number;
  criteriaVersion: number;
  basisComparison: ReviewBasisComparison;
  materialChanged: boolean;
  criteriaChanged: boolean;
  conflict: string;
  delivery: "pending" | "sent" | "failed";
  notification: "pending" | "sent" | "failed" | null;
  expiresAt: string;
};

/** The reviewer query attests whether evidence was available when it built this summary. */
export type ReviewerDisclosure = ReviewerSummary & { evidenceAvailable: boolean };

export type ReviewerPage = {
  assignment: ReviewerSummary;
  material: ReturnType<typeof encodeApplicationMaterial> | null;
  criteria: ReviewState["requests"][number]["criteria"] | null;
  draft: { revision: number; content: ReviewerDraft } | null;
  assessment: ReviewState["assessments"][number] | null;
  /** Whether a save, submission, or amendment can succeed now; writes check again on commit. */
  work: ReviewerWorkAvailability;
};

export type ReviewerResult<T> =
  | { status: "ok"; value: T }
  | { status: "not_found" | "forbidden" | "conflict" | "expired" | "limited" }
  | { status: "invalid"; error: ReviewerProblem };

export type ReviewerEvent = { action: string; actor: string | null; at: string; note: string };

export type ReviewerMessage = {
  id: string;
  to: string;
  kind: "invitation" | "submission";
  organization: string;
  title: string;
  applicant: string;
  reviewer: string;
  manager: string;
  managerEmail: string;
  dueDate: string | null;
  url: string;
};

/** The exact message a transaction participant must checkpoint before dispatching it. */
export const reviewerDeliverySchema = z.object({
  assignmentId: z.string(),
  kind: z.enum(["invitation", "submission"]),
  messageId: z.string(),
});

export type ReviewerDelivery = z.infer<typeof reviewerDeliverySchema>;

export type ReviewerWriteResult<T> =
  | { status: "ok"; value: T; reviewerDelivery?: ReviewerDelivery }
  | Exclude<ReviewerResult<T>, { status: "ok" }>;

export const reviewerHistoryInput = reviewerApplicationSchema.extend({
  ...auditPageInput.shape,
  assignmentId: z.uuid(),
});

export interface ManagerAssignmentService {
  history: (
    actor: Actor,
    input: z.input<typeof reviewerHistoryInput>,
  ) => Promise<ReviewerResult<{ entries: ReviewerEvent[]; nextCursor: string | null }>>;
  forApplication: (
    actor: Actor,
    input: z.infer<typeof reviewerApplicationSchema>,
  ) => Promise<ReviewerResult<ReviewerSummary[]>>;
  forApplicationPage: (
    actor: Actor,
    input: z.input<typeof applicationReviewersPageInput>,
  ) => Promise<ReviewerResult<{ assignments: ReviewerSummary[]; nextCursor: string | null }>>;
  invite: (
    actor: Actor,
    input: z.infer<typeof inviteReviewerSchema>,
  ) => Promise<ReviewerWriteResult<ReviewerSummary>>;
  manage: (
    actor: Actor,
    input: z.infer<typeof manageReviewerSchema>,
  ) => Promise<ReviewerWriteResult<ReviewerSummary>>;
}

export interface ReviewerParticipationService {
  assignmentAuthority: (
    actor: Actor,
    slug: string,
    ids: string[],
  ) => Promise<Pick<ReviewerDisclosure, "id" | "status" | "evidenceAvailable">[]>;
  list: (
    actor: Actor,
    input?: { workspaceSlug: string },
  ) => Promise<ReviewerResult<ReviewerDisclosure[]>>;
  listPage: (
    actor: Actor,
    input: z.input<typeof reviewerAssignmentsPageInput>,
  ) => Promise<ReviewerResult<{ assignments: ReviewerDisclosure[]; nextCursor: string | null }>>;
  read: (
    actor: Actor,
    input: z.infer<typeof reviewerAddressSchema>,
  ) => Promise<ReviewerResult<ReviewerPage & { assignment: ReviewerDisclosure }>>;
  respond: (
    actor: Actor,
    input: z.infer<typeof reviewerActionSchema>,
  ) => Promise<ReviewerResult<ReviewerDisclosure>>;
  saveDraft: (
    actor: Actor,
    input: z.infer<typeof saveReviewerDraftSchema>,
  ) => Promise<ReviewerResult<{ revision: number }>>;
  submit: (
    actor: Actor,
    input: z.infer<typeof submitReviewerSchema>,
  ) => Promise<ReviewerWriteResult<{ revision: number }>>;
}
