import { expect, it } from "vite-plus/test";

import { aiReviewRunLookupSchema, aiReviewRunRequestSchema } from "./ai-reviews";

const address = { workspaceSlug: "alder", publicId: "0123456789ab" };
const run = { ...address, runId: "10000000-0000-4000-8000-000000000001" };

it("requires a caller-generated run UUID even when using the current material", () => {
  expect(aiReviewRunRequestSchema.parse(run)).toEqual(run);
  expect(aiReviewRunRequestSchema.safeParse(address).success).toBe(false);
  expect(aiReviewRunRequestSchema.safeParse({ ...address, runId: "latest" }).success).toBe(false);
});

it.each(["expectedApplicationVersion", "expectedCriteriaVersion"])(
  "preserves a supplied %s and rejects version zero",
  (field) => {
    const request = { ...run, [field]: 1 };
    expect(aiReviewRunRequestSchema.parse(request)).toEqual(request);
    expect(aiReviewRunRequestSchema.safeParse({ ...run, [field]: 0 }).success).toBe(false);
  },
);

it("looks up a saved run by identity and rejects run-time version conditions", () => {
  expect(aiReviewRunLookupSchema.parse(run)).toEqual(run);
  expect(aiReviewRunLookupSchema.safeParse({ ...run, expectedApplicationVersion: 1 }).success).toBe(
    false,
  );
});
