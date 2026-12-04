import { appendFileSync } from "node:fs";

type JobResult = {
  result: string;
  outputs?: Record<string, unknown>;
};

type VerificationNeeds = Readonly<Record<string, JobResult>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isVerificationNeeds = (value: unknown): value is VerificationNeeds =>
  isRecord(value) &&
  Object.values(value).every(
    (job) =>
      isRecord(job) &&
      typeof job.result === "string" &&
      (job.outputs === undefined || isRecord(job.outputs)),
  );

export const evaluateVerificationGate = (needs: VerificationNeeds) => {
  const lines = ["### Verification Gate", "", "| Job | Outcome |", "| --- | --- |"];
  const failures: string[] = [];
  for (const [name, job] of Object.entries(needs)) {
    lines.push(`| ${name} | ${job.result} |`);
    if (job.result !== "success" && job.result !== "skipped") {
      failures.push(`${name}: ${job.result}`);
    }
  }

  const ranMain = needs.build?.result === "success";
  const ranDocs = needs["docs-verify"]?.result === "success";
  const ranRenovateOnly =
    needs.preflight?.outputs?.renovate_only === "true" && needs.renovate?.result === "success";

  if (needs.preflight?.result !== "success") {
    failures.push("preflight did not succeed");
  } else if (!ranMain && !ranDocs && !ranRenovateOnly) {
    failures.push("no verification path ran");
  }
  if (ranMain && (!needs.coverage || needs.coverage.result === "skipped")) {
    failures.push("coverage did not run");
  }

  return { failures, summary: `${lines.join("\n")}\n` };
};

if (import.meta.main) {
  const needs: unknown = JSON.parse(process.env.NEEDS_JSON ?? "null");
  if (!isVerificationNeeds(needs)) {
    throw new Error("NEEDS_JSON must be a GitHub Actions needs object with job results.");
  }

  const { failures, summary } = evaluateVerificationGate(needs);
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
  if (failures.length > 0) {
    console.error(`Verification failed: ${failures.join(", ")}`);
    process.exitCode = 1;
  }
}
