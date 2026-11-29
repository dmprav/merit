import { z } from "zod";

import type { ApplicationAuditAction } from "@merit/applications/domain";
import { provenanceSchema } from "@merit/auth";
import { publicIdSchema } from "@merit/db/identifiers";
import type { DecisionAuditAction } from "@merit/decisions/domain";
import { workspaceSlugSchema } from "@merit/organizations/api";
import type { RecommendationAuditAction } from "@merit/recommendations/domain";
import type { ReviewAuditAction } from "@merit/reviews/domain";
import type { RoundAuditAction } from "@merit/rounds/domain";

export const workspaceActivityInput = z.strictObject({
  workspaceSlug: workspaceSlugSchema,
  /** Matches the round and its applications, including their review requests, reviewer responses, assessments, recommendations, and committee decisions. */
  roundId: publicIdSchema.optional(),
  /** The recorded person's user ID; interfaces send it in a request body, never a URL. */
  personId: z.string().min(1).max(200).optional(),
  /** An opaque cursor from a previous page: URL-safe base64. */
  after: z
    .string()
    .max(200)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
  limit: z.number().int().min(1).max(50).default(50),
});

/** Every action the owners of the feed's subjects record; interfaces label each one. */
export type ActivityAction =
  | RoundAuditAction
  | ApplicationAuditAction
  | ReviewAuditAction
  | RecommendationAuditAction
  | DecisionAuditAction;

const activityRecordSchema = z.object({
  kind: z.enum(["application", "round"]),
  id: publicIdSchema,
  title: z.string(),
});

export const activityEntrySchema = z.object({
  id: z.uuid(),
  recordedAt: z.iso.datetime(),
  /** The name recorded with the event; null when none was recorded. */
  actor: z.string().nullable(),
  provenance: provenanceSchema.nullable(),
  /** A stored action name such as `application.created`; interfaces label unknown names generically. */
  action: z.string(),
  subject: z.object({
    type: z.string(),
    id: z.string(),
    revision: z.number().int().nullable(),
    name: z.string().nullable(),
    roundId: z.string().nullable(),
    applicationId: z.string().nullable(),
  }),
  /** The reason recorded with a withdrawal or reinstatement, or the explanation of an amended decision; null for other actions. */
  reason: z.string().nullable(),
  /** The record's current identity, or null when it no longer exists. */
  record: activityRecordSchema.nullable(),
});

const activityPersonSchema = z.object({ id: z.string(), name: z.string().nullable() });

export const workspaceActivitySchema = z.object({
  status: z.literal("ok"),
  entries: z.array(activityEntrySchema),
  /** Everyone with recorded activity in the workspace, for filtering. */
  people: z.array(activityPersonSchema),
  nextCursor: z.string().nullable(),
});

export type ActivityEntry = z.infer<typeof activityEntrySchema>;

export type ActivityPerson = z.infer<typeof activityPersonSchema>;

export type WorkspaceActivity = z.infer<typeof workspaceActivitySchema>;
