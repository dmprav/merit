import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { MAX_TRIALS, trialCount } from "@merit/evals/report";

import { evalSubject, readReport, type EvalSubject } from "./mcp-report.ts";
import { selectCases, toolsForCase } from "./select.ts";

const usage = `Usage: vp run eval mcp [codex|claude MODEL [--api-key]] [--workflow NAME] [--tool NAME] [--case ID] [--trials N] [--list]
       vp run eval mcp --resume REPORT.json`;
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    case: { type: "string", multiple: true },
    workflow: { type: "string", multiple: true },
    tool: { type: "string", multiple: true },
    trials: { type: "string" },
    resume: { type: "string" },
    list: { type: "boolean" },
    "api-key": { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

const repository = fileURLToPath(new URL("../../../../", import.meta.url));

const newReportPath = (mode: EvalSubject["mode"]) => {
  const root = join(repository, ".tmp", "evals", "mcp");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return join(mkdtempSync(join(root, `${mode}-`)), "report.json");
};

const executeRun = (subject: EvalSubject, cases: string[], trials: number, resume?: string) => {
  const output = resume ?? newReportPath(subject.mode);
  console.log(`Report: ${output}`);
  console.log(`Running ${cases.length} MCP scenarios × ${trials} trial(s) (${subject.mode})`);
  const result = spawnSync("vp", ["test", "--config", "vitest.eval.config.ts"], {
    cwd: join(repository, "app"),
    stdio: "inherit",
    env: {
      ...process.env,
      MERIT_EVAL_MODE: subject.mode,
      MERIT_EVAL_CASES: JSON.stringify(cases),
      MERIT_EVAL_MODEL: subject.model ?? "",
      MERIT_EVAL_AUTH: subject.auth ?? "",
      MERIT_EVAL_OUTPUT: output,
      MERIT_EVAL_TRIALS: String(trials),
      MERIT_EVAL_RESUME: resume ? "1" : "",
    },
  });
  if (result.error) {
    throw result.error;
  }
  if (statSync(output, { throwIfNoEntry: false })?.size) {
    const report = spawnSync(process.execPath, ["app/tests/evals/mcp/report.ts", output], {
      cwd: repository,
      stdio: "inherit",
    });
    if (report.error) {
      throw report.error;
    }
    if (report.status !== 0) {
      return report.status ?? 1;
    }
  }
  return result.status ?? 1;
};

const run = () => {
  if (values.help) {
    console.log(usage);
    return 0;
  }
  if (values.resume !== undefined) {
    if (positionals.length || Object.keys(values).length !== 1) {
      throw new Error(
        "Use only --resume REPORT.json to continue with the report's original options.",
      );
    }
    const path = resolve(values.resume);
    const report = readReport(path);
    if (report.version !== 6 || report.complete) {
      throw new Error(`Resume requires an incomplete version 6 report: ${path}`);
    }
    return executeRun(report, report.selected, report.trials, path);
  }
  const [client, model] = positionals;
  const scripted = positionals.length === 0 && !values["api-key"];
  const live =
    positionals.length === 2 && (client === "codex" || client === "claude") && model?.trim();
  if (!scripted && !live) {
    console.error(usage);
    return 2;
  }

  const cases = selectCases(values);
  if (values.list) {
    for (const item of cases) {
      console.log([item.id, item.workflow, toolsForCase(item).join(", ")].join("\t"));
    }
    console.log(`${cases.length} scenarios`);
    return 0;
  }
  const trials = trialCount.safeParse(Number(values.trials ?? 1));
  if (!trials.success) {
    throw new Error(`--trials requires an integer from 1 to ${MAX_TRIALS}.`);
  }
  const subject = evalSubject.parse(
    scripted
      ? { mode: "scripted", auth: null, model: null }
      : { mode: client, auth: values["api-key"] ? "api-key" : "subscription", model },
  );
  return executeRun(
    subject,
    cases.map(({ id }) => id),
    trials.data,
  );
};

try {
  process.exitCode = run();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not run MCP evals.");
  process.exitCode = 1;
}
