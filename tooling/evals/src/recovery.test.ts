import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, vi } from "vite-plus/test";
import { z } from "zod";

import { openCheckpoint } from "./checkpoint";
import {
  finishCheckpoint,
  recoveryIdentity,
  recoverySchema,
  resumeCheckpoint,
  terminalProviderStatus,
  validateRecovery,
} from "./recovery";
import { reportHeader, trialIdentity, validateCohort } from "./report";

const resultSchema = trialIdentity.extend({ httpStatus: z.int() });
const schema = reportHeader.extend({
  subject: z.object({ mode: z.enum(["live", "scripted"]) }),
  results: z.array(resultSchema),
  recovery: recoverySchema("ai-review", resultSchema).optional(),
});

type Report = z.infer<typeof schema>;

const initial = (selected = ["case"]): Report => {
  const plan = { selected, trials: 3 };
  return {
    head: "revision",
    casesHash: "a".repeat(64),
    subjectHash: "b".repeat(64),
    startedAt: "2026-01-01T00:00:00Z",
    complete: false,
    subject: { mode: "live" },
    ...plan,
    results: [],
    recovery: recoveryIdentity("ai-review", "c".repeat(64), plan),
  };
};

const stoppedStatus = (result: { httpStatus: number }) => terminalProviderStatus(result.httpStatus);

const parse = (data: unknown, path: string) => {
  const report = schema.parse(data);
  validateCohort(report, path);
  validateRecovery(report, report.recovery?.stopped, path, stoppedStatus);
  return report;
};

const identity = (report: Report) => ({
  ...report,
  recovery: recoveryIdentity("ai-review", "c".repeat(64), report),
});

test("saves nonterminal failures, stops at a credential error, and retries only unfinished trials", async ({
  onTestFinished,
}) => {
  const folder = await mkdtemp(join(tmpdir(), "merit-recovery-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "report.json");
  const checkpoint = await openCheckpoint(path, { initial: initial() });
  const execute = vi.fn(async (trial: z.infer<typeof trialIdentity>) => ({
    ...trial,
    httpStatus: trial.trial === 1 ? 503 : 401,
  }));
  expect(await finishCheckpoint(checkpoint, path, () => execute, stoppedStatus)).toBe(false);
  expect(execute.mock.calls.map(([trial]) => trial.trial)).toEqual([1, 2]);
  const interruption = parse(JSON.parse(await readFile(path, "utf8")), path);
  expect(interruption.complete).toBe(false);
  expect(interruption.results).toEqual([{ id: "case", trial: 1, httpStatus: 503 }]);
  expect(interruption.recovery?.stopped).toEqual({
    result: { id: "case", trial: 2, httpStatus: 401 },
    httpStatus: 401,
  });

  const resumed = await resumeCheckpoint(path, parse, identity);
  await expect(resumeCheckpoint(path, parse, identity)).rejects.toThrow("eval report");
  const retry = vi.fn(async (trial: z.infer<typeof trialIdentity>) => ({
    ...trial,
    httpStatus: 200,
  }));
  expect(await finishCheckpoint(resumed, path, () => retry, stoppedStatus)).toBe(true);
  expect(retry.mock.calls.map(([trial]) => trial.trial)).toEqual([2, 3]);
  const complete = parse(JSON.parse(await readFile(path, "utf8")), path);
  expect(complete.complete).toBe(true);
  expect(complete.results[0]).toEqual(interruption.results[0]);
  expect(complete.recovery?.stopped).toBeUndefined();
  await expect(resumeCheckpoint(path, parse, identity)).rejects.toThrow("incomplete");
});

test("leaves an incompatible checkpoint intact and finalizes an all-saved run without setup", async ({
  onTestFinished,
}) => {
  const folder = await mkdtemp(join(tmpdir(), "merit-finalize-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "report.json");
  const report = initial();
  report.results = [1, 2, 3].map((trial) => ({ id: "case", trial, httpStatus: 200 }));
  await (await openCheckpoint(path, { initial: report })).close();
  const before = await readFile(path, "utf8");
  await expect(
    resumeCheckpoint(path, parse, (saved) => ({ ...identity(saved), head: "different" })),
  ).rejects.toThrow("original worktree");
  expect(await readFile(path, "utf8")).toBe(before);
  const checkpoint = await resumeCheckpoint(path, parse, identity);
  const prepare = vi.fn(() => {
    throw new Error("Cannot call a provider to finalize a report");
  });
  expect(await finishCheckpoint(checkpoint, path, prepare, stoppedStatus)).toBe(true);
  expect(prepare).not.toHaveBeenCalled();
  expect(parse(JSON.parse(await readFile(path, "utf8")), path)).toEqual({
    ...report,
    complete: true,
  });
});

test("rejects a stopped diagnostic that is inconsistent with the saved cohort", () => {
  const report = initial();
  const stopped = { httpStatus: 429, result: { id: "case", trial: 2, httpStatus: 429 } };
  expect(() => parse({ ...report, recovery: { ...report.recovery, stopped } }, "bad.json")).toThrow(
    "Invalid stopped trial",
  );
});

test.each([
  ["case", "another", "extra"],
  ["another", "case"],
])(
  "rejects an edited case selection or order without rewriting the report",
  async (...selected) => {
    const folder = await mkdtemp(join(tmpdir(), "merit-edited-plan-"));
    try {
      const path = join(folder, "report.json");
      const report = { ...initial(["case", "another"]), selected };
      await (await openCheckpoint(path, { initial: report })).close();
      const before = await readFile(path, "utf8");
      await expect(
        resumeCheckpoint(path, parse, identity).then((checkpoint) => checkpoint.close()),
      ).rejects.toThrow("original worktree, cases, trial count and runner");
      expect(await readFile(path, "utf8")).toBe(before);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
);
