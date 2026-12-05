import { expect, test, vi } from "vite-plus/test";

import { readHistoryLog } from "./ci-flake-github";
import {
  type FlakeRow,
  parseHistoryArgs,
  parseHistoryJobs,
  recordFlakeHistory,
} from "./ci-flake-history";
import { readTestFindings } from "./ci-flake-logs";

const timestamp = "2026-12-04T22:55:58.8496446Z";

test("combines a structured Playwright finding and a legacy list retry into one test signature", () => {
  const log = [
    `${timestamp}   ✘  194 [webkit-mobile] › tests/browser/navigation.spec.ts:215:3 › shell › focus @cross-browser (1.8s)`,
    `${timestamp}   ✓  194 [webkit-mobile] › tests/browser/navigation.spec.ts:215:3 › shell › focus @cross-browser (retry #1) (1.8s)`,
    `${timestamp}   ✘  195 [firefox] › tests/browser/navigation.spec.ts:220:3 › shell › scroll (1.8s)`,
    `${timestamp}   ✓  195 [firefox] › tests/browser/navigation.spec.ts:220:3 › shell › scroll (retry #2) (1.8s)`,
    `${timestamp} #### Failed and flaky tests`,
    timestamp,
    `${timestamp} - **FLAKY** navigation.spec.ts › shell › focus [webkit-mobile] (\`navigation.spec.ts:215\`): Error: focus lost`,
    `${timestamp} ### Other output`,
    `${timestamp} - **FAILED** unrelated output`,
  ].join("\r\n");

  expect(readTestFindings(log)).toEqual([
    { kind: "flaky", browser: "webkit-mobile", test: "navigation.spec.ts › shell › focus" },
    { kind: "flaky", browser: "firefox", test: "navigation.spec.ts › shell › scroll" },
  ]);
});

const run = { databaseId: 10, event: "pull_request", headBranch: "main", headSha: "abc123" };
const job = {
  id: 1,
  name: "integration (1/3)",
  head_sha: run.headSha,
  run_attempt: 1,
  conclusion: "failure",
};
const vitestSummary = `#### Failed and flaky tests

- **FAILED** requests: saves the draft (\`app/tests/drafts.integration.ts\`): AssertionError
`;
const signature = "app/tests/drafts.integration.ts › requests: saves the draft";

test("requires a later success of the same job shard on the run SHA and separates main failures", () => {
  const jobs = parseHistoryJobs(
    [
      {
        jobs: [
          { ...job, id: 3, run_attempt: 2, conclusion: "success" },
          { ...job, id: 4, name: "integration (2/3)" },
          {
            ...job,
            id: 5,
            name: "integration (2/3)",
            run_attempt: 2,
            conclusion: "success",
            head_sha: "other",
          },
        ],
      },
      { jobs: [job, { ...job, id: 2, run_attempt: 2, conclusion: "cancelled" }] },
    ],
    run.headSha,
  );
  expect(jobs.map(({ id }) => id)).toEqual([3, 4, 1, 2]);
  const totals = new Map<string, FlakeRow>();
  recordFlakeHistory(totals, run, jobs, (id) => (id === 1 ? vitestSummary : undefined));
  recordFlakeHistory(totals, { ...run, databaseId: 11, event: "push" }, [job], () => vitestSummary);
  recordFlakeHistory(
    totals,
    { ...run, databaseId: 12, event: "workflow_dispatch", headBranch: "trial" },
    [job],
    () => vitestSummary,
  );

  expect([...totals.values()]).toEqual([
    { job: "integration", test: signature, prFlakes: 1, mainFailures: 1, browsers: new Set() },
  ]);
});

test("uses job-level evidence for reruns and main failures when names are unavailable", () => {
  const tests = { ...job, name: "tooling-self-tests" };
  const totals = new Map<string, FlakeRow>();
  recordFlakeHistory(
    totals,
    run,
    [tests, { ...tests, id: 2, run_attempt: 3, conclusion: "success" }],
    () => undefined,
  );
  recordFlakeHistory(
    totals,
    { ...run, databaseId: 11, event: "push" },
    [{ ...tests, id: 3, conclusion: "timed_out" }],
    () => undefined,
  );

  expect([...totals.values()]).toEqual([
    {
      job: "tooling-self-tests",
      test: "(job failure)",
      prFlakes: 1,
      mainFailures: 1,
      browsers: new Set(),
    },
  ]);
});

test("counts an in-job retry in a green run once across browser projects and shards", () => {
  const browserJob = { ...job, name: "browser-storybook (1/2)", conclusion: "success" };
  const totals = new Map<string, FlakeRow>();
  recordFlakeHistory(
    totals,
    run,
    [browserJob, { ...browserJob, id: 2, name: "browser-storybook (2/2)" }],
    (id) => {
      const browser = id === 1 ? "firefox" : "webkit-mobile";
      return `#### Failed and flaky tests

- **FLAKY** navigation.spec.ts › focus [${browser}] (\`navigation.spec.ts:215\`): Error
`;
    },
  );

  expect([...totals.values()]).toEqual([
    {
      job: "browser-storybook",
      test: "navigation.spec.ts › focus",
      prFlakes: 1,
      mainFailures: 0,
      browsers: new Set(["firefox", "webkit-mobile"]),
    },
  ]);
});

test("keeps a failed job's evidence when the log only identifies flaky tests", () => {
  const browserJob = { ...job, name: "browser-storybook (1/2)" };
  const log = `#### Failed and flaky tests

- **FLAKY** navigation.spec.ts › focus [webkit-mobile] (\`navigation.spec.ts:215\`): Error
`;
  const totals = new Map<string, FlakeRow>();
  recordFlakeHistory(
    totals,
    run,
    [browserJob, { ...browserJob, id: 2, run_attempt: 2, conclusion: "success" }],
    (id) => (id === browserJob.id ? log : undefined),
  );
  recordFlakeHistory(totals, { ...run, databaseId: 11, event: "push" }, [browserJob], () => log);

  expect([...totals.values()]).toEqual([
    {
      job: "browser-storybook",
      test: "navigation.spec.ts › focus",
      prFlakes: 1,
      mainFailures: 1,
      browsers: new Set(["webkit-mobile"]),
    },
    {
      job: "browser-storybook",
      test: "(job failure)",
      prFlakes: 1,
      mainFailures: 1,
      browsers: new Set(),
    },
  ]);
});

test("reads an optional whole-number run count", () => {
  expect(parseHistoryArgs([])).toBe(100);
  expect(parseHistoryArgs(["--", "30"])).toBe(30);
  expect(() => parseHistoryArgs(["30abc"])).toThrow(
    '[run-count] must be a whole number of at least 1 (got "30abc").',
  );
  expect(() => parseHistoryArgs(["30", "40"])).toThrow('Unexpected argument "40".');
  expect(() => parseHistoryArgs(["--limit", "30"])).toThrow("Unknown option '--limit'");
});

test("retries a transient log download timeout", async () => {
  const read = vi.fn<(id: number) => Promise<string>>();
  read
    .mockRejectedValueOnce(
      Object.assign(new Error("gh failed"), { stderr: "TLS handshake timeout" }),
    )
    .mockResolvedValueOnce("retained job log");

  await expect(readHistoryLog(123, read)).resolves.toBe("retained job log");
  expect(read.mock.calls).toEqual([[123], [123]]);
});

test.each([404, 410])(
  "retains job-level evidence when the log is unavailable (HTTP %i)",
  async (status) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const read = vi
      .fn<(id: number) => Promise<string>>()
      .mockRejectedValue(
        Object.assign(new Error("gh failed"), { stderr: `gh: Log unavailable (HTTP ${status})` }),
      );
    try {
      await expect(readHistoryLog(123, read)).resolves.toBeUndefined();
      expect(read).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(
        `Verify job 123 log: HTTP ${status}. Using its job conclusion only.`,
      );
    } finally {
      warn.mockRestore();
    }
  },
);

test("reports a fatal log request without exposing a signed URL", async () => {
  const read = vi.fn<(id: number) => Promise<string>>().mockRejectedValue(
    Object.assign(new Error("gh failed"), {
      stderr: "gh: Forbidden (HTTP 403) https://example.test/log?sig=fixture-value",
    }),
  );
  await expect(readHistoryLog(123, read)).rejects.toThrow(/^Verify job 123 log: HTTP 403$/);
  expect(read).toHaveBeenCalledOnce();
});
