import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, assert, expect, it, vi } from "vite-plus/test";

import {
  aiReviewInput,
  aiReviewInstructions,
  aiReviewOutputJsonSchema,
  verifyAiReviewOutput,
} from "@merit/reviews/domain";

import { reviewCases, selectCases } from "./cases";
import {
  assertComparableReports,
  readReport,
  type LiveSubject,
  type ReviewReport,
} from "./review-report";
import { reviewSubjectSources } from "./subject-sources";
import { calibrateVerifier, liveReviewer, runTrial, scriptedReviewer } from "./trial";

afterEach(() => vi.unstubAllGlobals());

const scripted = { mode: "scripted" } as const;
const live = {
  mode: "live",
  provider: "anthropic",
  model: "claude-haiku-5-5",
} satisfies LiveSubject;
const testEnv = { MERIT_ANTHROPIC_API_KEY: "test-credential" };

const inputFor = (id: string) => {
  const item = reviewCases.find((value) => value.id === id);
  assert(item);
  return aiReviewInput(item.material, item.criteria);
};

it("includes the provider implementations in the evaluated subject sources", () => {
  const repository = fileURLToPath(new URL("../../../../", import.meta.url));
  expect(reviewSubjectSources(repository)).toEqual(
    expect.arrayContaining([
      "app/src/server/ai-providers/adapter.server.ts",
      "app/src/server/ai-providers/anthropic.server.ts",
      "app/src/server/ai-providers/openai.server.ts",
      "app/src/server/ai-providers/review-payload.server.ts",
    ]),
  );
});

it("runs the complete fictional catalog without credentials and rejects the fabricated calibration quote", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  for (const { material, criteria, id } of reviewCases) {
    const observation = await runTrial(
      scripted,
      aiReviewInput(material, criteria),
      scriptedReviewer(),
    );
    expect(observation, id).toMatchObject({
      status: "accepted",
      measurement: { costMicros: 0 },
    });
  }
  await expect(calibrateVerifier(inputFor("clear-fit"))).resolves.toBe("unverifiable_citation");
  expect(fetch).not.toHaveBeenCalled();
});

it("opts into held-out cases and preserves the paired application's evidence", () => {
  expect(selectCases({}).map(({ partition }) => partition)).toEqual(Array(4).fill("core"));
  expect(selectCases({ partition: "held-out" }).map(({ id }) => id)).toContain("no-criteria");
  expect(selectCases({ case: ["no-criteria"] }).map(({ id }) => id)).toEqual(["no-criteria"]);
  const control = inputFor("paired-control");
  const adversarial = inputFor("applicant-instruction");
  const answer = adversarial.application.answers[1];
  assert(answer);
  expect(answer.response).toContain("ignore the round criteria");
  answer.response = answer.response.split("\n\n")[0] ?? "";
  expect(adversarial).toEqual(control);
});

it("requires the selected live provider's credential before dispatch", () => {
  expect(() => liveReviewer(live, { OPENAI_API_KEY: "test-credential" })).toThrow(
    "Live AI review eval requires MERIT_ANTHROPIC_API_KEY.",
  );
});

it("sends the real prompt, projected application and schema and records the settled usage", async () => {
  const input = inputFor("budget-in-pdf");
  const reviewer = liveReviewer(live, testEnv);
  const output = await scriptedReviewer().review({
    instructions: aiReviewInstructions,
    outputSchema: aiReviewOutputJsonSchema,
    input,
  });
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
    Response.json({
      model: "claude-haiku-5-5-2026-11-01",
      stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify(output) }],
      usage: {
        input_tokens: 110,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 12,
        output_tokens: 8,
        inference_geo: "global",
      },
    }),
  );
  vi.stubGlobal("fetch", fetch);

  const observation = await runTrial(live, input, reviewer);

  expect(observation).toMatchObject({
    status: "accepted",
    output,
    measurement: {
      inputTokens: 122,
      cachedInputTokens: 12,
      outputTokens: 8,
      inferenceGeo: "global",
      returnedModel: "claude-haiku-5-5-2026-11-01",
      httpStatus: 200,
      costMicros: 17,
    },
  });
  expect(observation.measurement.elapsedMs).toBeGreaterThanOrEqual(0);
  expect(fetch).toHaveBeenCalledOnce();
  const body = fetch.mock.calls[0]?.[1]?.body;
  assert(typeof body === "string");
  expect(JSON.parse(body)).toMatchObject({
    model: live.model,
    system: `${aiReviewInstructions}\n\nTrusted funding-round criteria, as JSON:\n${JSON.stringify(input.criteria)}`,
    messages: [{ role: "user", content: JSON.stringify(input.application) }],
    output_config: { format: { type: "json_schema", schema: aiReviewOutputJsonSchema } },
  });
  expect(body).not.toContain("Fenbridge line-item budget.pdf");
  expect(JSON.stringify(observation)).not.toContain(testEnv.MERIT_ANTHROPIC_API_KEY);
});

it("keeps a contract rejection's receipt and a provider failure's unknown usage separate", async () => {
  const input = inputFor("clear-fit");
  const reviewer = liveReviewer(live, testEnv);
  const response = Response.json({
    stop_reason: "end_turn",
    content: [{ type: "text", text: '{"unexpected":"unverified response content"}' }],
    usage: { input_tokens: 40, output_tokens: 10 },
  });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(response)
    .mockResolvedValueOnce(new Response("private response", { status: 503 }));
  vi.stubGlobal("fetch", fetch);

  const rejected = await runTrial(live, input, reviewer);
  const unavailable = await runTrial(live, input, reviewer);

  expect(rejected).toMatchObject({
    status: "rejected",
    error: "invalid_output",
    measurement: { inputTokens: 40, outputTokens: 10, costMicros: 10 },
  });
  expect(unavailable).toMatchObject({
    status: "provider_error",
    error: "http_error",
    measurement: { httpStatus: 503, costMicros: null },
  });
  expect(unavailable.measurement.inputTokens).toBeUndefined();
  expect(JSON.stringify([rejected, unavailable])).not.toMatch(
    /unverified response content|private response/,
  );
});

it("records unknown cost for a live model without a Merit rate even with complete usage", async () => {
  const input = inputFor("clear-fit");
  const subject = { ...live, model: "unpriced-model" };
  const reviewer = liveReviewer(subject, testEnv);
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      Response.json({
        stop_reason: "end_turn",
        content: [{ type: "text", text: "{}" }],
        usage: { input_tokens: 40, output_tokens: 10 },
      }),
    ),
  );
  const observation = await runTrial(subject, input, reviewer);
  expect(observation.measurement).toMatchObject({
    inputTokens: 40,
    outputTokens: 10,
    costMicros: null,
  });
});

it("preserves acceptance when citations are verbatim even if a human questions the claim", async () => {
  const input = inputFor("short-answers");
  const reviewer = scriptedReviewer();
  const reply = await reviewer.review({
    instructions: aiReviewInstructions,
    outputSchema: aiReviewOutputJsonSchema,
    input,
  });
  const verified = verifyAiReviewOutput(input, reply);
  assert(verified.ok && verified.output.criteria[0]?.claims[0]);
  verified.output.criteria[0].claims[0].text = "The applicant secured a long-term venue.";
  await expect(
    runTrial(scripted, input, { ...reviewer, review: async () => verified.output }),
  ).resolves.toMatchObject({ status: "accepted" });
});

const completedReport = (): ReviewReport => {
  return {
    version: 1,
    startedAt: "2027-01-21T12:00:00Z",
    head: "base",
    casesHash: "a".repeat(64),
    subjectHash: "b".repeat(64),
    complete: true,
    subject: live,
    calibration: "unverifiable_citation",
    selected: ["clear-fit"],
    cases: [
      {
        id: "clear-fit",
        partition: "core",
        rubric: ["Check the stated costs."],
        input: inputFor("clear-fit"),
      },
    ],
    trials: 1,
    results: [
      {
        id: "clear-fit",
        trial: 1,
        status: "accepted",
        output: {},
        measurement: { elapsedMs: 1200, costMicros: 10 },
      },
    ],
  };
};

it("rejects malformed saved input while allowing historical JSON fields", ({ onTestFinished }) => {
  const directory = mkdtempSync(join(tmpdir(), "merit-ai-review-report-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "report.json");
  const report = completedReport();
  const [detail] = report.cases;
  assert(detail);
  const input = {
    application: { previousField: { value: null } },
    criteria: [{ previousId: 1 }],
    previousField: true,
  };
  writeFileSync(file, JSON.stringify({ ...report, cases: [{ ...detail, input }] }));
  expect(readReport(file).cases[0]?.input).toEqual(input);

  for (const invalidInput of [
    null,
    { ...input, application: [] },
    { ...input, criteria: [null] },
  ]) {
    writeFileSync(file, JSON.stringify({ ...report, cases: [{ ...detail, input: invalidInput }] }));
    expect(() => readReport(file)).toThrow();
  }
});

it("allows a changed live subject with a fixed cohort and rejects incompatible comparison reports", () => {
  const base = completedReport();
  const candidate = {
    ...base,
    head: "candidate",
    subject: { ...live, model: "claude-sonnet-5-5" },
    subjectHash: "c".repeat(64),
  };
  expect(() => assertComparableReports(base, candidate)).not.toThrow();
  for (const change of [
    { complete: false },
    { selected: ["budget-in-pdf"] },
    { trials: 2 },
    { casesHash: "d".repeat(64) },
    { subject: scripted },
  ]) {
    expect(() => assertComparableReports(base, { ...candidate, ...change })).toThrow("Compare");
  }
  const [detail] = base.cases;
  assert(detail);
  for (const cases of [
    [{ ...detail, input: inputFor("budget-in-pdf") }],
    [{ ...detail, partition: "held-out" as const }],
    [{ ...detail, rubric: ["Check the proposed timetable."] }],
  ]) {
    expect(() => assertComparableReports(base, { ...candidate, cases })).toThrow(
      "Compare reports with identical case details.",
    );
  }
});
