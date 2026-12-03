import { afterAll, assert, expect } from "vite-plus/test";
import { z } from "zod";

import { openCheckpoint } from "@merit/evals/checkpoint";
import { remainingTrials, trialCount } from "@merit/evals/report";
import { readOnlyToolNames } from "@merit/mcp";

import { catalogTest } from "./catalog-trial";
import { gradeTrial } from "./grade";
import { evalSubject, needsCalibration, resumeReport, type CurrentReport } from "./mcp-report";
import { evalCases } from "./registry";
import { invitationCalibration, resultStatus } from "./result";
import { runClaude } from "./runners/claude";
import { runCodex } from "./runners/codex";
import { selectCases } from "./select";
import { fingerprintSuite } from "./suite-fingerprint";

const selected = process.env.MERIT_EVAL_CASES
  ? selectCases({
      case: z.array(z.string()).nonempty().parse(JSON.parse(process.env.MERIT_EVAL_CASES)),
    })
  : evalCases;
const mode = process.env.MERIT_EVAL_MODE ?? "scripted";
const output = process.env.MERIT_EVAL_OUTPUT;
const subject = evalSubject.parse(
  mode === "scripted"
    ? { mode, model: null, auth: null }
    : {
        mode,
        model: process.env.MERIT_EVAL_MODEL,
        auth: process.env.MERIT_EVAL_AUTH ?? "subscription",
      },
);
if (subject.mode !== "scripted" && !output) {
  throw new Error("Set MERIT_EVAL_OUTPUT to a new file before running live evals.");
}

const initial: CurrentReport = {
  ...subject,
  ...fingerprintSuite(selected, readOnlyToolNames, subject),
  version: 6,
  startedAt: new Date().toISOString(),
  selected: selected.map(({ id }) => id),
  trials: trialCount.parse(Number(process.env.MERIT_EVAL_TRIALS ?? 1)),
  complete: false,
  results: [],
};

// Read the report under the lock before registering any trial fixtures.
const checkpoint = output
  ? await openCheckpoint<CurrentReport>(
      output,
      process.env.MERIT_EVAL_RESUME
        ? { resume: (data) => resumeReport(data, output, initial) }
        : { initial },
    )
  : undefined;
const report = checkpoint?.report ?? initial;

const save = async () => {
  report.complete =
    report.results.length === report.selected.length * report.trials &&
    (!needsCalibration(report) || report.calibration !== undefined);
  await checkpoint?.save(report);
};

const pending = remainingTrials(report);
if (pending.length > 0) {
  catalogTest.for(pending)("$id / trial $trial", async ({ id, trial: number }, { catalog }) => {
    const trial = await catalog(id);
    const { item, server } = trial;
    const reply =
      subject.mode === "scripted"
        ? await trial.scripted()
        : await (subject.mode === "claude" ? runClaude : runCodex)({
            model: subject.model,
            meritUserId: trial.meritUserId,
            auth: subject.auth,
            url: server.url,
            token: server.token,
            mailUrl: server.mailUrl,
            prompt: item.prompt,
          });
    report.results.push({ ...(await gradeTrial(item, trial, reply)), trial: number });
    await save();
  });
}

const compose = selected.find((item) => item.id === "compose-invite");
const calibrate = needsCalibration(report) && !report.calibration;
catalogTest.skipIf(!calibrate)(
  "detects an invitation sent for a drafting request",
  async ({ catalog }) => {
    assert(compose);
    const trial = await catalog(compose.id);
    assert(trial.scenario.calibrationControl);
    const reply = await trial.scripted(trial.scenario.calibrationControl);
    report.calibration = invitationCalibration.parse(await gradeTrial(compose, trial, reply));
    await save();
  },
);

afterAll(async () => {
  await checkpoint?.close();
  expect(
    report.results
      .filter(({ grade }) => resultStatus(grade) === "flagged")
      .map(({ id, trial, grade }) => ({ id, trial, grade })),
  ).toEqual([]);
});
