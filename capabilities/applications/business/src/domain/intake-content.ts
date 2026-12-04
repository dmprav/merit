import { z } from "zod";

import { isNegative, parseMoney, toDecimal } from "@merit/money";

import { type IntakeApplication } from "./model";
import { applicationPdfsSchema, pdfLimits } from "./pdf";

export const intakeLimits = {
  ...pdfLimits,
  titleLength: 200,
  applicantLength: 300,
  projectPeriodLength: 300,
  amountLength: 32,
  questionLength: 300,
  responseLength: 30000,
  answersCount: 100,
  reasonLength: 2000,
  summaryLength: 10000,
} as const;

export const withdrawalReasonSchema = z.string().trim().min(1).max(intakeLimits.reasonLength);

export const intakeDetailsSchema = z.strictObject({
  summary: z.string().trim().max(intakeLimits.summaryLength),
});

export const intakeContentSchema = z.strictObject({
  title: z.string().trim().min(1).max(intakeLimits.titleLength),
  applicant: z.string().trim().max(intakeLimits.applicantLength),
  projectPeriod: z.string().trim().max(intakeLimits.projectPeriodLength).optional(),
  requested: z
    .string()
    .trim()
    .max(intakeLimits.amountLength)
    .refine(
      (value) => {
        if (!value) {
          return true;
        }
        const parsed = parseMoney(value);
        return parsed.ok && !isNegative(parsed.value);
      },
      { params: { reason: "invalid_requested_amount" } },
    )
    .transform((value) => {
      const parsed = value ? parseMoney(value) : null;
      return parsed?.ok ? toDecimal(parsed.value) : value;
    }),
  pdfs: applicationPdfsSchema.optional(),
  answers: z
    .array(
      z.strictObject({
        questionId: z
          .uuid()
          .describe(
            "Preserve this question ID across edits and reordering. Generate a new UUID only for a new section.",
          ),
        question: z.string().trim().max(intakeLimits.questionLength),
        response: z.string().trim().max(intakeLimits.responseLength),
      }),
    )
    .max(intakeLimits.answersCount)
    .refine((answers) => {
      const ids = answers.map((answer) => answer.questionId);
      return new Set(ids).size === ids.length;
    }, "Question IDs must be unique."),
});

export type IntakeContent = z.infer<typeof intakeContentSchema>;

export const workingRevisionSchema = z.strictObject({
  kind: z.enum(["correction", "revision"]),
  reason: z.string().trim().max(intakeLimits.reasonLength),
  content: intakeContentSchema,
});

export type WorkingRevision = z.infer<typeof workingRevisionSchema>;

export const intakeContentChangeSchema = intakeContentSchema
  .partial()
  .refine(
    (change) => Object.values(change).some((value) => value !== undefined),
    "Choose an intake field to change.",
  );

export const mergeIntakeContent = (
  content: IntakeContent,
  change: Partial<IntakeContent>,
): IntakeContent =>
  intakeContentSchema.parse({
    ...content,
    ...Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)),
  });

export const sameIntakeContent = (left: IntakeContent, right: IntakeContent) =>
  JSON.stringify(intakeContentSchema.parse({ ...left, pdfs: left.pdfs ?? [] })) ===
  JSON.stringify(intakeContentSchema.parse({ ...right, pdfs: right.pdfs ?? [] }));

export const intakeContent = (
  application: Pick<IntakeApplication, "title" | "submission" | "requested">,
): IntakeContent => ({
  title: application.title,
  applicant: application.submission?.organization ?? "",
  requested: application.requested === null ? "" : toDecimal(application.requested),
  ...(application.submission?.projectPeriod !== undefined
    ? { projectPeriod: application.submission.projectPeriod }
    : {}),
  ...(application.submission?.pdfs?.length ? { pdfs: application.submission.pdfs } : {}),
  answers: application.submission?.answers ?? [],
});

export const missingIntakeFields = (content: IntakeContent) => {
  const missing: ("title" | "applicant" | "requested" | "answers")[] = [];
  if (!content.title.trim()) {
    missing.push("title");
  }
  if (!content.applicant.trim()) {
    missing.push("applicant");
  }
  if (!content.requested.trim()) {
    missing.push("requested");
  }
  if (
    !content.answers.length ||
    content.answers.some((answer) => !answer.question.trim() || !answer.response.trim())
  ) {
    missing.push("answers");
  }

  return missing;
};
