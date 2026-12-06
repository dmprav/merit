import { z } from "zod";

import { materialVersionSchema } from "@merit/applications/domain";
import { calendarDateSchema } from "@merit/dates";
import { provenanceSchema } from "@merit/identity";
import { encodeMoney, moneyDataSchema, parseMoney } from "@merit/money";
import { reviewCriteriaSchema, criteriaVersionSchema } from "@merit/rounds/domain";

import { reviewRevisionSchema } from "./versions";

export const assessmentPositions = ["Fund", "Fund with a condition", "Defer", "Decline"] as const;
export const zeroAmountAssessmentPositions = ["Decline", "Defer"] as const;
export const assessmentPositionSchema = z.enum(assessmentPositions);

export const assessmentObservationsSchema = z
  .array(
    z.object({
      criterionId: z.uuid().nullable(),
      criterion: z.string().max(200),
      text: z.string().max(5000),
    }),
  )
  .max(100);

const assessmentFields = z.strictObject({
  applicationVersion: materialVersionSchema.nullable(),
  criteriaVersion: criteriaVersionSchema.nullable(),
  date: calendarDateSchema.nullable(),
  position: assessmentPositionSchema.nullable(),
  amount: moneyDataSchema.refine((value) => !value.minorUnits.startsWith("-")).nullable(),
  reasoning: z.string().trim().min(1).max(20000),
  observations: assessmentObservationsSchema,
});

const matchesFundingPosition = ({ position, amount }: z.infer<typeof assessmentFields>) =>
  position === null ||
  amount === null ||
  zeroAmountAssessmentPositions.some((zeroAmount) => zeroAmount === position) ===
    (amount.minorUnits === "0");

const positionError = {
  message: "Check the stated funding position and amount.",
  path: ["amount"],
};

export const assessmentInputSchema = assessmentFields.refine(matchesFundingPosition, positionError);

export const assessmentAmountEntrySchema = z
  .string()
  .transform((text, ctx) => {
    const parsed = parseMoney(text);
    if (!parsed.ok || text.startsWith("-")) {
      ctx.addIssue({ code: "custom" });
      return z.NEVER;
    }
    return encodeMoney(parsed.value);
  })
  .nullable();

/** Convert editable decimal text when it becomes a recorded assessment. */
export const assessmentEntrySchema = assessmentFields
  .extend({
    amount: assessmentAmountEntrySchema,
  })
  .refine(matchesFundingPosition, positionError);

export const recorderSchema = z.object({
  userId: z.string(),
  name: z.string(),
  recordedAt: z.string(),
  provenance: provenanceSchema.optional(),
});

// A request closed by the application's withdrawal is distinguishable from a manager's cancellation.
export const reviewClosureCauses = ["application_withdrawn", "round_ended"] as const;
const closureSchema = recorderSchema.extend({
  cause: z.enum(reviewClosureCauses).optional(),
});

export const assessmentVersionSchema = z.object({
  content: assessmentInputSchema,
  criteria: reviewCriteriaSchema.nullable(),
  recorder: recorderSchema.nullable(),
  note: z.string().max(2000),
});

// PostgreSQL returns UUIDs in lowercase. Commands and retries compare these IDs in memory.
export const reviewIdSchema = z.uuid().toLowerCase();

export const reviewStateSchema = z.object({
  revision: reviewRevisionSchema,
  requests: z.array(
    z.object({
      id: reviewIdSchema,
      contactId: z.string(),
      reviewer: z.string(),
      applicationVersion: materialVersionSchema,
      criteriaVersion: criteriaVersionSchema,
      criteria: reviewCriteriaSchema,
      status: z.enum(["outstanding", "received", "cancelled"]),
      recorder: recorderSchema.nullable(),
      closedBy: closureSchema.nullable(),
    }),
  ),
  assessments: z.array(
    z.object({
      id: reviewIdSchema,
      contactId: z.string(),
      reviewer: z.string(),
      requestId: reviewIdSchema.nullable(),
      previousId: reviewIdSchema.nullable(),
      authorUserId: z.string().nullable().optional(),
      versions: z.array(assessmentVersionSchema).min(1),
    }),
  ),
});

export type ReviewState = z.infer<typeof reviewStateSchema>;

export type AssessmentInput = z.infer<typeof assessmentInputSchema>;

export const emptyReviews = (): ReviewState => ({
  revision: reviewRevisionSchema.parse(0),
  requests: [],
  assessments: [],
});
