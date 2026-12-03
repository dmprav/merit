import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { assertComparableReports, readReport, type ReviewReport } from "./review-report";

const repository = fileURLToPath(new URL("../../../../", import.meta.url));

type NamedRun = { label: string; report: ReviewReport };

type Result = ReviewReport["results"][number];

const cost = (micros: number | null) =>
  micros === null ? "unknown" : `$${(micros / 1_000_000).toFixed(6)}`;

const summarize = ({
  label,
  report: { complete, startedAt, head, subjectHash, subject, trials, selected, results },
}: NamedRun) => {
  const description =
    subject.mode === "live" ? `${subject.provider} / ${subject.model}` : "scripted";
  const accepted = results.filter(({ status }) => status === "accepted").length;
  const rejected = results.filter(({ status }) => status === "rejected").length;
  const providerErrors = results.length - accepted - rejected;
  const costs = results.map(({ measurement }) => measurement.costMicros);
  const knownCosts = costs.filter((value) => value !== null);
  const knownCost = knownCosts.length
    ? knownCosts.reduce((total, value) => total + value, 0)
    : null;
  return {
    description: `${label} — ${description} at ${startedAt} (HEAD ${head}, subject ${subjectHash})`,
    completion: complete ? "Complete" : "Incomplete",
    saved: `${results.length}/${selected.length * trials}`,
    accepted,
    rejected,
    providerErrors,
    knownCost,
    unknownCosts: costs.length - knownCosts.length,
  };
};

const printSummary = (runs: NamedRun[], markdown: boolean) => {
  if (markdown) {
    console.log("## AI review eval\n");
  }
  for (const run of runs) {
    const summary = summarize(run);
    const errors = summary.providerErrors === 1 ? "provider error" : "provider errors";
    const spend =
      run.report.subject.mode === "scripted"
        ? "Scripted trials used no billable provider calls."
        : `Estimated cost for saved trials with known pricing and usage ${cost(summary.knownCost)}.`;
    console.log(summary.description);
    console.log(
      `\n${summary.completion}, ${summary.saved} trials saved. ${summary.accepted} accepted, ${summary.rejected} rejected by the contract, ${summary.providerErrors} ${errors}. ${spend} Saved trials with unknown cost ${summary.unknownCosts}.\n`,
    );
    const stopped = run.report.recovery?.stopped;
    if (stopped) {
      console.log(
        `Stopped at ${stopped.result.id}/${stopped.result.trial} after provider HTTP ${stopped.httpStatus}.\n`,
      );
      printResult(run.label, stopped.result, markdown);
    }
  }
  console.log("Calibration rejected a fabricated quote outside the trial counts.");
};

const printData = (label: string, value: unknown, markdown: boolean) => {
  const json = JSON.stringify(value, null, 2);
  console.log(
    markdown
      ? `\n<details>\n<summary>${label}</summary>\n\n\`\`\`json\n${json}\n\`\`\`\n\n</details>\n`
      : `${label}\n${json}`,
  );
};

const printResult = (label: string, result: Result, markdown: boolean) => {
  const { status, trial, measurement } = result;
  const {
    elapsedMs,
    httpStatus,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    returnedModel,
    inferenceGeo,
    costMicros,
  } = measurement;
  const verdict = status === "accepted" ? "accepted" : `${status} (${result.error})`;
  const provider = [
    httpStatus === undefined ? undefined : `HTTP ${httpStatus}`,
    returnedModel,
    inferenceGeo === undefined ? undefined : `${inferenceGeo} inference`,
  ].filter(Boolean);
  console.log(
    `${markdown ? "- " : ""}${label} trial ${trial} — ${verdict}, ${elapsedMs} ms, ${inputTokens ?? "unknown"} input / ${cachedInputTokens ?? "unknown"} cached input / ${outputTokens ?? "unknown"} output tokens, estimated cost ${cost(costMicros)}${provider.length ? `, ${provider.join(", ")}` : ""}`,
  );
  if (status === "accepted") {
    printData(`${label} trial ${trial} accepted output`, result.output, markdown);
  }
};

const printCases = (runs: NamedRun[], candidate: ReviewReport, markdown: boolean) => {
  for (const { id, partition, rubric, input } of candidate.cases) {
    console.log(`\n${markdown ? "### " : ""}${id} (${partition})\n`);
    console.log("Manual review checklist\n");
    for (const item of rubric) {
      console.log(`- ${item}`);
    }
    console.log();
    printData("Review input", input, markdown);
    const results = runs.flatMap(({ label, report }) =>
      report.results.filter((item) => item.id === id).map((result) => ({ label, result })),
    );
    results.sort((first, second) => first.result.trial - second.result.trial);
    for (const { label, result } of results) {
      printResult(label, result, markdown);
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
    throw new Error("Usage: vp run eval report ai-review [--markdown] BASE.json [CANDIDATE.json]");
  }
  const candidate = readReport(resolve(repository, second ?? first));
  const runs: NamedRun[] = [{ label: second ? "Candidate" : "Run", report: candidate }];
  if (second) {
    const base = readReport(resolve(repository, first));
    assertComparableReports(base, candidate);
    runs.unshift({ label: "Base", report: base });
  }
  printSummary(runs, values.markdown ?? false);
  printCases(runs, candidate, values.markdown ?? false);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not report AI review evals.");
  process.exitCode = 1;
}
