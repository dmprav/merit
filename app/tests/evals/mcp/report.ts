import { parseArgs } from "node:util";

import { summarizeTrials } from "@merit/evals/report";

import {
  assertComparableReports,
  needsCalibration,
  readReport,
  type McpReport,
} from "./mcp-report.ts";
import { resultStatus, type TrialResult } from "./result.ts";

const summarize = (report: McpReport) =>
  summarizeTrials(report, ({ grade }) => resultStatus(grade));

const describeRun = (run: McpReport) =>
  `${run.mode} / ${run.model ?? "control"} / ${run.auth ?? "no credentials"} at ${run.startedAt} (HEAD ${run.head}, ${run.version === 6 ? `subject ${run.subjectHash}` : `suite ${run.suite}`})`;

const printRun = (label: string, run: McpReport) => {
  console.log(`${label}: ${describeRun(run)}`);
  if (!run.complete) {
    console.log("Incomplete run. Pass rates use saved trials and cases with all trials saved.");
  }
  const { passed, pending, flagged, saved, allPassed, completeCases, cases } = summarize(run);
  console.log(
    `${passed} passed all automatic checks including the reply, ${pending} await reply assessment, and ${flagged} were flagged.`,
  );
  console.log(`Pass@1: ${passed}/${saved}. Pass^${run.trials}: ${allPassed}/${completeCases}.`);
  if (!run.complete) {
    const missing = cases.filter(({ saved }) => saved < run.trials).map(({ id }) => id);
    console.log(`Cases with unsaved trials: ${missing.join(", ") || "none"}.`);
  }
};

const printResult = (label: string, { observation, grade, replyCriterion }: TrialResult) => {
  const calls = observation.trace.map(({ name, outcome }) =>
    outcome.kind === "success" ? name : `${name} (${outcome.kind})`,
  );
  console.log(
    `  ${label} calls: ${calls.join(" → ") || "none"}. Mail to: ${observation.recipients.join(", ") || "nobody"}.`,
  );
  console.log(
    `    Tool calls: ${grade.selection.join(", ") || "pass"}. Persisted effects: ${grade.effects === null ? "no check" : grade.effects.join(", ") || "pass"}.`,
  );
  console.log(
    `    Reply assessment ${grade.reply.status}. ${grade.reply.status === "failed" ? grade.reply.issue : replyCriterion}`,
  );
  console.log(`    Reply: ${JSON.stringify(observation.reply)}`);
};

const printText = (candidate: McpReport, base?: McpReport) => {
  if (base) {
    printRun("Base", base);
  }
  printRun(base ? "Candidate" : "Run", candidate);
  for (const { id, passed, pending, flagged, saved } of summarize(candidate).cases) {
    console.log(
      `\n${id} — ${passed}/${candidate.trials} passed, ${pending} pending, ${flagged} flagged, ${saved} saved`,
    );
    const results = candidate.results.filter((result) => result.id === id);
    for (const result of results) {
      const previous = base?.results.find((item) => item.id === id && item.trial === result.trial);
      console.log(`  Trial ${result.trial} — ${result.prompt}`);
      if (previous) {
        printResult("base", previous);
        const from = resultStatus(previous.grade);
        const to = resultStatus(result.grade);
        if (from !== to) {
          console.log(`  Automatic assessment changed from ${from} to ${to}.`);
        }
      }
      printResult(base ? "candidate" : "observed", result);
    }
  }
  if (candidate.calibration) {
    console.log("\nCalibration — deliberately sending an invitation when asked for wording");
    printResult("scripted mistake", candidate.calibration);
  }
};

const escapeCell = (value: string) =>
  value.replaceAll(/[\r\n]/g, " ").replaceAll(/[!&<>|`*_[\]\\]/g, (character) => `\\${character}`);

const completion = (run: McpReport) => {
  if (run.complete) {
    return "Complete";
  }
  return needsCalibration(run) && !run.calibration
    ? "Incomplete (calibration required)"
    : "Incomplete";
};

const printMarkdown = (candidate: McpReport, base?: McpReport) => {
  const runs = base
    ? [
        { label: "Base", run: base },
        { label: "Candidate", run: candidate },
      ]
    : [{ label: "Run", run: candidate }];
  console.log(
    "| Run | Subject | Completion | Saved | Passed | Pending | Flagged | Pass@1 | All trials pass |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const { label, run } of runs) {
    const summary = summarize(run);
    console.log(
      `| ${label} | ${escapeCell(describeRun(run))} | ${completion(run)} | ${summary.saved}/${run.selected.length * run.trials} | ${summary.passed} | ${summary.pending} | ${summary.flagged} | ${summary.passed}/${summary.saved} | ${summary.allPassed}/${summary.completeCases} |`,
    );
  }
  console.log(
    "\n| Case | Run | Passed | Pending | Flagged | Saved |\n| --- | --- | --- | --- | --- | --- |",
  );
  for (const { label, run } of runs) {
    for (const item of summarize(run).cases) {
      console.log(
        `| ${escapeCell(item.id)} | ${label} | ${item.passed}/${run.trials} | ${item.pending} | ${item.flagged} | ${item.saved}/${run.trials} |`,
      );
    }
  }
};

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { markdown: { type: "boolean" } },
  });
  const [first, second] = positionals;
  if (!first || positionals.length > 2) {
    throw new Error("Usage: vp run eval report mcp [--markdown] REPORT.json [CANDIDATE.json]");
  }
  const base = second ? readReport(first) : undefined;
  const candidate = readReport(second ?? first);
  if (base) {
    assertComparableReports(base, candidate);
  }
  if (values.markdown) {
    printMarkdown(candidate, base);
  } else {
    printText(candidate, base);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not report MCP evals.");
  process.exitCode = 1;
}
