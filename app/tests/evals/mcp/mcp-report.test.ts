import { execFileSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { existsSync } from "node:fs";
import { readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, vi } from "vite-plus/test";

import { openCheckpoint } from "@merit/evals/checkpoint";
import { fingerprint } from "@merit/evals/fingerprint";
import { remainingTrials } from "@merit/evals/report";

import {
  assertComparableReports,
  parseReport,
  resumeReport,
  type CurrentReport,
} from "./mcp-report";
import { withTrialDirectory } from "./runners/process";

vi.mock(import("node:fs/promises"), async (importOriginal) => {
  const fs = await importOriginal();
  return { ...fs, rename: vi.fn(fs.rename) };
});

const passed = (trial: number): CurrentReport["results"][number] => ({
  id: "track-unassigned",
  trial,
  prompt: "What needs review?",
  replyCriterion: "Reports the unassigned applications",
  observation: {
    kind: "workflow",
    trace: [],
    recipients: [],
    reply: "One application needs review.",
  },
  grade: { selection: [], effects: null, reply: { status: "passed" } },
});

const current: CurrentReport = {
  version: 6,
  startedAt: "2026-01-01T00:00:00.000Z",
  head: "revision",
  casesHash: fingerprint({ case: "track-unassigned", grader: 1 }),
  subjectHash: fingerprint({ model: "model-a" }),
  sourceHash: fingerprint({ edits: false }),
  mode: "codex",
  model: "model-a",
  auth: "api-key",
  selected: ["track-unassigned"],
  trials: 2,
  complete: false,
  results: [],
};

test("resumes only missing trial positions and rejects a different run identity", () => {
  const saved = { ...current, results: [passed(2)] };
  const resumed = resumeReport(saved, "report.json", current);
  expect(remainingTrials(resumed)).toEqual([{ id: "track-unassigned", trial: 1 }]);
  for (const mismatch of [
    { sourceHash: fingerprint({ edits: true }) },
    { subjectHash: fingerprint({ model: "model-b" }) },
    { casesHash: fingerprint({ grader: 2 }) },
    { trials: 3 },
    { auth: "subscription" as const },
  ]) {
    expect(() => resumeReport(saved, "report.json", { ...current, ...mismatch })).toThrow(
      "Resume requires the original worktree, cases, trial count and runner",
    );
  }
});

test("checks cohorts and allows another evaluated subject only on the same grading basis", () => {
  const base = parseReport({ ...current, complete: true, results: [passed(1), passed(2)] }, "base");
  const candidate = parseReport(
    { ...base, model: "model-b", subjectHash: fingerprint("new subject") },
    "candidate",
  );
  expect(() => assertComparableReports(base, candidate)).not.toThrow();
  expect(() => assertComparableReports(base, { ...candidate, complete: false })).toThrow(
    "complete reports",
  );
  expect(() =>
    assertComparableReports(
      base,
      parseReport({ ...candidate, casesHash: fingerprint("new grader") }, "new grader"),
    ),
  ).toThrow("same case and grading basis");
  expect(() => parseReport({ ...current, results: [passed(1), passed(1)] }, "duplicates")).toThrow(
    "trial count",
  );
  expect(() => parseReport({ ...current, results: [passed(3)] }, "out of range")).toThrow(
    "trial count",
  );
  expect(() =>
    parseReport({ ...current, complete: true, results: [passed(1)] }, "missing trial"),
  ).toThrow("trial count");
});

test("publishes a private checkpoint and gives a resumed run exclusive access", async () => {
  await withTrialDirectory(async (directory) => {
    const file = join(directory, "report.json");
    const initial = await openCheckpoint(file, { initial: current });
    try {
      await initial.save({ ...current, results: [passed(1)] });
      await expect(
        openCheckpoint(file, { resume: (data) => resumeReport(data, file, current) }),
      ).rejects.toThrow();
      expect((await stat(file)).mode & 0o777).toBe(0o600);
    } finally {
      await initial.close();
    }
    const resumed = await openCheckpoint(file, {
      resume: (data) => resumeReport(data, file, current),
    });
    try {
      expect(resumed.report.results).toEqual([passed(1)]);
      await resumed.save({
        ...resumed.report,
        complete: true,
        results: [...resumed.report.results, passed(2)],
      });
    } finally {
      await resumed.close();
    }
    const complete = parseReport(JSON.parse(await readFile(file, "utf8")), file);
    expect(complete.complete).toBe(true);
    await expect(openCheckpoint(file, { initial: current })).rejects.toThrow();
    expect(parseReport(JSON.parse(await readFile(file, "utf8")), file)).toEqual(complete);
    return file;
  });
});

test("publishes overlapping snapshots in call order and holds the lock while closing", async () => {
  await withTrialDirectory(async (directory) => {
    const file = join(directory, "report.json");
    const checkpoint = await openCheckpoint(file, { initial: { results: [0] } });
    const { rename: publish } = await vi.importActual<{ rename: typeof rename }>(
      "node:fs/promises",
    );
    const interleaving = new EventEmitter();
    const writing = once(interleaving, "writing");
    const resumeWrite = once(interleaving, "resumeWrite");
    vi.mocked(rename).mockImplementationOnce(async (from, to) => {
      interleaving.emit("writing");
      await resumeWrite;
      await publish(from, to);
    });

    const older = checkpoint.save({ results: [1] });
    await writing;
    const snapshot = { results: [1, 2] };
    const newer = checkpoint.save(snapshot);
    snapshot.results.push(3);
    const closing = checkpoint.close();
    const heldWhileWriting = existsSync(`${file}.lock`);
    interleaving.emit("resumeWrite");

    await Promise.all([older, newer, closing]);
    expect(heldWhileWriting).toBe(true);
    expect(existsSync(`${file}.lock`)).toBe(false);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ results: [1, 2] });
    return file;
  });
});

test("rejects a trial count that would overflow an array", () => {
  expect(() => parseReport({ ...current, trials: 4294967296 }, "oversized")).toThrow(
    "between 1 and 1000",
  );
});

test("shows whether a scripted report completed its required calibration in Markdown", async () => {
  await withTrialDirectory(async (directory) => {
    const file = join(directory, "report.json");
    const command = fileURLToPath(new URL("./report.ts", import.meta.url));
    const result = { ...passed(1), id: "compose-invite" };
    const report = {
      ...current,
      mode: "scripted",
      model: null,
      auth: null,
      selected: [result.id],
      trials: 1,
      results: [result],
    };

    const markdown = () =>
      execFileSync(process.execPath, [command, "--markdown", file], { encoding: "utf8" });

    await writeFile(file, JSON.stringify(report));
    expect(markdown()).toContain("| Incomplete (calibration required) | 1/1 |");
    await writeFile(
      file,
      JSON.stringify({
        ...report,
        complete: true,
        calibration: {
          ...result,
          observation: {
            ...result.observation,
            recipients: ["priya@example.test"],
            trace: [
              {
                name: "invite_reviewer",
                source: "merit",
                outcome: { kind: "success", content: {} },
              },
            ],
          },
          grade: {
            ...result.grade,
            selection: ["Unexpected invite_reviewer"],
            effects: ["Unexpected reviewer assignments"],
          },
        },
      }),
    );
    expect(markdown()).toContain("| Complete | 1/1 |");
    return file;
  });
});

test("renders pending and passed trials in Markdown and still reads a legacy report", async () => {
  await withTrialDirectory(async (directory) => {
    const file = join(directory, "report.json");
    const command = fileURLToPath(new URL("./report.ts", import.meta.url));
    const pending = passed(2);
    pending.grade.reply = { status: "pending" };
    await writeFile(
      file,
      JSON.stringify({ ...current, complete: true, results: [passed(1), pending] }),
    );
    const modern = execFileSync(process.execPath, [command, "--markdown", file], {
      encoding: "utf8",
    });
    expect(modern).toContain("| track-unassigned | Run | 1/2 | 1 | 0 | 2/2 |");
    const { trial, ...legacy } = passed(1);
    expect(trial).toBe(1);
    await writeFile(
      file,
      JSON.stringify({
        ...current,
        version: 5,
        suite: "legacy",
        complete: true,
        results: [legacy],
      }),
    );
    const older = execFileSync(process.execPath, [command, file], { encoding: "utf8" });
    expect(older).toContain("Pass@1: 1/1. Pass^1: 1/1.");
    return file;
  });
});
