import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { summarizeTrials } from "@merit/evals/report";

import { assertComparable, parseReport, type AssistantReport } from "./report";

const repository = fileURLToPath(new URL("../../../../", import.meta.url));

const read = (file: string) =>
  parseReport(JSON.parse(readFileSync(resolve(repository, file), "utf8")), file);

type NamedRun = { label: string; report: AssistantReport };

const print = (label: string, report: AssistantReport, markdown: boolean) => {
  const { complete, results, subject } = report;
  const summary = summarizeTrials(report, ({ grade }) =>
    grade === "passed" ? "passed" : grade === null ? "pending" : "flagged",
  );
  const model = subject.mode === "scripted" ? "scripted" : `${subject.provider} / ${subject.model}`;
  console.log(`${markdown ? "### " : ""}${label} · ${model}\n`);
  console.log(`HEAD ${report.head}, subject ${report.subjectHash}\n`);
  console.log(
    `${complete ? "Complete" : "Incomplete"} · ${results.length}/${report.selected.length * report.trials} saved · ${summary.passed} passed · ${summary.flagged} failed · ${summary.pending} ungraded\n`,
  );
};

const printCases = (selected: string[], runs: NamedRun[], markdown: boolean) => {
  for (const id of selected) {
    console.log(`\n${markdown ? "### " : ""}${id}\n`);
    const results = runs.flatMap(({ label, report }) =>
      report.results.filter((item) => item.id === id).map((result) => ({ label, result })),
    );
    results.sort((first, second) => first.result.trial - second.result.trial);
    for (const { label, result } of results) {
      const outcomes = result.attempts.map(({ outcome }) => outcome ?? "unsettled").join(", ");
      console.log(
        `${markdown ? "- " : ""}${label} trial ${result.trial} · ${result.grade ?? "ungraded"} · ${result.status}${outcomes ? ` (${outcomes})` : ""}`,
      );
      for (const { name, passed } of result.checks) {
        console.log(`  - ${passed ? "Pass" : "Fail"} · ${name}`);
      }
    }
  }
  console.log();
};

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { markdown: { type: "boolean" } },
  });
  const [first, second] = positionals;
  if (!first || positionals.length > 2) {
    throw new Error("Usage: vp run eval:assistant:report [--markdown] BASE.json [CANDIDATE.json]");
  }
  const base = read(first);
  const candidate = second ? read(second) : undefined;
  if (candidate) {
    assertComparable(base, candidate);
  }
  const markdown = values.markdown ?? false;
  if (markdown) {
    console.log("## Assistant eval\n");
  }
  const runs = candidate
    ? [
        { label: "Base", report: base },
        { label: "Candidate", report: candidate },
      ]
    : [{ label: "Run", report: base }];
  for (const { label, report } of runs) {
    print(label, report, markdown);
  }
  printCases(base.selected, runs, markdown);
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Could not read the Assistant eval report.",
  );
  process.exitCode = 1;
}
