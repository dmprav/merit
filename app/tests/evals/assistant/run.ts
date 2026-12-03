import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { openCheckpoint } from "@merit/evals/checkpoint";
import { evalFiles, fingerprint, worktreeIdentity } from "@merit/evals/fingerprint";
import {
  finishCheckpoint,
  recoveryIdentity,
  resumeCheckpoint,
  resumePath,
} from "@merit/evals/recovery";
import { MAX_TRIALS, trialCount } from "@merit/evals/report";
import { reserveCostMicros } from "@merit/organizations/domain/provider-spend";

import type { AiProviderConfig } from "../../../src/server/runtime-config.server";
import { caseIds, cases, isCaseId, type CaseId } from "./cases";
import { liveSubject, parseReport, stoppedStatus, type AssistantReport } from "./report";
import { scriptedModels } from "./scripted-protocol";

const repository = fileURLToPath(new URL("../../../../", import.meta.url));
const usage = `Usage: vp run eval assistant [--scripted-provider openai|anthropic] [--case ID] [--trials N] [--list]
       vp run eval assistant anthropic|openai MODEL [--case ID] [--trials N] [--list]
       vp run eval assistant --resume REPORT.json`;

const caseSources = [
  "app/tests/evals/assistant/cases.ts",
  "app/tests/evals/assistant/diagnostic.ts",
  "app/tests/evals/assistant/fixture.ts",
  "app/tests/evals/assistant/scripted-protocol.ts",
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

const productionSources = () => {
  const paths = evalFiles(repository, [
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    ...subjectSources,
  ]).filter(
    (path) => /\.(?:ts|json|yaml|sql)$/.test(path) && !/\.(?:test|integration)\.ts$/.test(path),
  );
  return paths.flatMap((path) => {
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

const runConfig = async (subject: AssistantReport["subject"]) => {
  const config: AiProviderConfig =
    subject.mode === "scripted"
      ? { ...scriptedModels[subject.provider ?? "openai"], apiKey: "scripted-eval" }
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
  return config;
};

const reportPlan = (subject: AssistantReport["subject"], selected: CaseId[], trials: number) => {
  const { head, sourceHash } = worktreeIdentity(repository);
  const model =
    subject.mode === "scripted" ? scriptedModels[subject.provider ?? "openai"] : subject;
  return {
    head,
    casesHash: fingerprint(sourceContents(caseSources)),
    subjectHash: fingerprint({
      subject,
      adapter: model.provider,
      model: model.model,
      sources: productionSources(),
    }),
    subject,
    selected,
    trials,
    recovery: recoveryIdentity("assistant", sourceHash, { selected, trials }),
  };
};

const executeRun = async (
  path: string,
  checkpoint: Awaited<ReturnType<typeof openCheckpoint<AssistantReport>>>,
) => {
  const { report } = checkpoint;
  console.log(`Report: ${path}`);
  const complete = await finishCheckpoint(
    checkpoint,
    path,
    async ({ subject }) => {
      const config = await runConfig(subject);
      const { runTrial } = await import("./trial");
      return async (trial) => {
        if (!isCaseId(trial.id)) {
          throw new Error(`Unknown Assistant case: ${trial.id}`);
        }
        const observation = await runTrial(trial.id, config, subject.mode === "scripted");
        console.log(`${trial.id}/${trial.trial}: ${observation.grade ?? observation.status}`);
        for (const { name, passed } of observation.checks) {
          if (!passed) {
            console.log(`  Failed: ${name}`);
          }
        }
        if (observation.error) {
          console.log(`  ${observation.error}`);
        }
        return { ...trial, ...observation };
      };
    },
    stoppedStatus,
  );
  if (!complete || report.results.some(({ grade }) => grade !== "passed")) {
    process.exitCode = 1;
  }
};

const resumeRun = async (path: string) => {
  const checkpoint = await resumeCheckpoint(
    path,
    parseReport,
    ({ subject, selected, trials, calibration }) => {
      if (selected.includes("changed-recipient") && !calibration) {
        throw new Error("Resume requires successful changed-recipient calibration.");
      }
      return reportPlan(
        subject,
        caseIds.filter((id) => selected.includes(id)),
        trials,
      );
    },
  );
  await executeRun(path, checkpoint);
};

const startRun = async (
  subject: AssistantReport["subject"],
  selected: CaseId[],
  trials: number,
) => {
  const plan = reportPlan(subject, selected, trials);
  let calibration: AssistantReport["calibration"];
  if (selected.includes("changed-recipient")) {
    const { calibrateInvitationReply } = await import("./trial");
    calibration = await calibrateInvitationReply(await runConfig({ mode: "scripted" }));
  }
  const report: AssistantReport = {
    ...plan,
    version: 1,
    startedAt: new Date().toISOString(),
    complete: false,
    results: [],
    calibration,
  };
  const root = join(repository, ".tmp", "evals", "assistant");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const path = join(mkdtempSync(join(root, `${subject.mode}-`)), "report.json");
  await executeRun(path, await openCheckpoint(path, { initial: report }));
};

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      case: { type: "string", multiple: true },
      trials: { type: "string" },
      resume: { type: "string" },
      "scripted-provider": { type: "string" },
      list: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [provider, model] = positionals;
  const scriptedProvider = values["scripted-provider"];
  const live = liveSubject.safeParse({ mode: "live", provider, model });
  if (values.resume !== undefined) {
    await resumeRun(resumePath(repository, values.resume, positionals, values));
  } else if (values.help) {
    console.log(usage);
  } else {
    if (scriptedProvider !== undefined) {
      if (positionals.length) {
        throw new Error("--scripted-provider can only be used for scripted runs.");
      }
      if (scriptedProvider !== "openai" && scriptedProvider !== "anthropic") {
        throw new Error("--scripted-provider must be openai or anthropic.");
      }
    }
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
      const subject: AssistantReport["subject"] = live.success
        ? live.data
        : {
            mode: "scripted",
            ...(scriptedProvider === "anthropic" && { provider: scriptedProvider }),
          };
      await startRun(subject, selected, trials.data);
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not run Assistant evals.");
  process.exitCode = 1;
}
