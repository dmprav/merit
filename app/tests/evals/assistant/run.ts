import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { openCheckpoint } from "@merit/evals/checkpoint";
import { fingerprint } from "@merit/evals/fingerprint";
import { MAX_TRIALS, remainingTrials, trialCount } from "@merit/evals/report";
import { reserveCostMicros } from "@merit/organizations/domain/provider-spend";

import type { AiProviderConfig } from "../../../src/server/runtime-config.server";
import { caseIds, cases, isCaseId, type CaseId } from "./cases";
import { liveSubject, type AssistantReport } from "./report";

const repository = fileURLToPath(new URL("../../../../", import.meta.url));
const usage =
  "Usage: vp run eval assistant [anthropic|openai MODEL] [--case ID] [--trials N] [--list]";

const caseSources = [
  "app/tests/evals/assistant/cases.ts",
  "app/tests/evals/assistant/diagnostic.ts",
  "app/tests/evals/assistant/fixture.ts",
  "app/tests/evals/assistant/scripted-provider.ts",
  "app/tests/evals/assistant/trial.ts",
  "capabilities/grantmaking/business/tests/contact-work.ts",
  "capabilities/organizations/business/tests/seed-workspace.ts",
  "capabilities/reviews/business/src/server/testing.ts",
  "tooling/testing/database/test-database.ts",
];

const subjectSources = [
  "app/package.json",
  "app/src/server/assistant",
  "app/src/server/ai-providers",
  "app/src/server/ai-provider-attempt.server.ts",
  "app/src/server/bounded-body.server.ts",
  "app/src/server/provider-request.server.ts",
  "app/src/server/runtime-config.server.ts",
  "app/src/server/services.server.ts",
  "capabilities/access/src",
  ":(glob)capabilities/*/ai/src/**",
  ":(glob)capabilities/*/business/src/**",
  "foundation/ai/src",
  "foundation/db/database",
  "foundation/db/src/identifiers.ts",
  "foundation/http/src",
  "pnpm-lock.yaml",
];

const sourceContents = (paths: string[]) =>
  paths.map((path) => [path, readFileSync(join(repository, path), "utf8")]);

const git = (args: string[]) => execFileSync("git", args, { cwd: repository, encoding: "utf8" });

const productionSources = () => {
  const paths = new Set(
    git(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...subjectSources])
      .split("\0")
      .filter(
        (path) => /\.(?:ts|json|yaml|sql)$/.test(path) && !/\.(?:test|integration)\.ts$/.test(path),
      ),
  );
  return [...paths].sort().flatMap((path) => {
    try {
      return sourceContents([path]);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return [];
      }
      throw error;
    }
  });
};

const executeRun = async (
  subject: AssistantReport["subject"],
  selected: CaseId[],
  trials: number,
) => {
  const config: AiProviderConfig =
    subject.mode === "scripted"
      ? { provider: "openai", apiKey: "scripted-eval", model: "gpt-4.1-mini" }
      : (await import("../../../src/server/runtime-config.server")).readAiProviderConfig({
          ...process.env,
          MERIT_AI_CHAT_PROVIDER: subject.provider,
          MERIT_AI_CHAT_MODEL: subject.model,
        });
  if (!config.apiKey) {
    const key = config.provider === "anthropic" ? "MERIT_ANTHROPIC_API_KEY" : "OPENAI_API_KEY";
    throw new Error(`The live Assistant eval requires ${key}.`);
  }
  if (subject.mode === "live") {
    reserveCostMicros(
      { provider: config.provider, requestedModel: config.model },
      { inputBytes: 0, maxOutputTokens: 0 },
    );
  }
  const report: AssistantReport = {
    version: 1,
    startedAt: new Date().toISOString(),
    head: git(["rev-parse", "HEAD"]).trim(),
    casesHash: fingerprint(sourceContents(caseSources)),
    subjectHash: fingerprint({
      subject,
      adapter: config.provider,
      model: config.model,
      sources: productionSources(),
    }),
    complete: false,
    subject,
    selected,
    trials,
    results: [],
  };
  const root = join(repository, ".tmp", "evals", "assistant");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const path = join(mkdtempSync(join(root, `${subject.mode}-`)), "report.json");
  const checkpoint = await openCheckpoint(path, { initial: report });
  console.log(`Report: ${path}`);
  try {
    const { runTrial } = await import("./trial");
    for (const trial of remainingTrials(report)) {
      if (!isCaseId(trial.id)) {
        throw new Error(`Unknown Assistant case: ${trial.id}`);
      }
      const observation = await runTrial(trial.id, config, subject.mode === "scripted");
      report.results.push({ ...trial, ...observation });
      await checkpoint.save(report);
      console.log(`${trial.id}/${trial.trial}: ${observation.grade ?? observation.status}`);
      for (const { name, passed } of observation.checks) {
        if (!passed) {
          console.log(`  Failed: ${name}`);
        }
      }
      if (observation.error) {
        console.log(`  ${observation.error}`);
      }
    }
    await checkpoint.save({ ...report, complete: true });
  } finally {
    await checkpoint.close();
  }
  if (report.results.some(({ grade }) => grade !== "passed")) {
    process.exitCode = 1;
  }
};

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      case: { type: "string", multiple: true },
      trials: { type: "string" },
      list: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [provider, model] = positionals;
  const live = liveSubject.safeParse({ mode: "live", provider, model });
  if (values.help) {
    console.log(usage);
  } else {
    if (positionals.length !== 0 && (positionals.length !== 2 || !live.success)) {
      throw new Error(usage);
    }
    const invalid = values.case?.find((id) => !isCaseId(id));
    if (invalid !== undefined) {
      throw new Error(`Unknown Assistant case: ${JSON.stringify(invalid)}`);
    }
    const selected = caseIds.filter((id) => values.case?.includes(id) ?? true);
    if (values.list) {
      for (const id of selected) {
        console.log(`${id}\t${cases[id]}`);
      }
    } else {
      const trials = trialCount.safeParse(Number(values.trials ?? 1));
      if (!trials.success) {
        throw new Error(`--trials requires an integer from 1 to ${MAX_TRIALS}.`);
      }
      await executeRun(live.success ? live.data : { mode: "scripted" }, selected, trials.data);
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not run Assistant evals.");
  process.exitCode = 1;
}
