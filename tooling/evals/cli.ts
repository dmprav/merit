import { spawnSync } from "node:child_process";
import { constants } from "node:os";
import { join } from "node:path";

import { stripLeadingSeparator } from "../cli.ts";
import { REPO_ROOT } from "../paths.ts";

const suites = "mcp|ai-review|assistant";
const usage = `Usage: vp run eval <${suites}> [suite args]
       vp run eval report <${suites}> [report args]`;

const isHelp = (arg: string | undefined) => arg === "--help" || arg === "-h";

const run = (args: string[]) => {
  const argv = stripLeadingSeparator(args);
  const report = argv[0] === "report";
  const [suite, ...suiteArgs] = report ? argv.slice(1) : argv;
  if (isHelp(suite) || argv.length === 0) {
    console.log(usage);
    return 0;
  }
  if (suite !== "mcp" && suite !== "ai-review" && suite !== "assistant") {
    console.error(suite === undefined ? "Choose a report suite." : `Unknown eval suite: ${suite}`);
    console.error(usage);
    return 2;
  }

  const entry = report ? (suite === "assistant" ? "report-cli.ts" : "report.ts") : "run.ts";
  const script = `tests/evals/${suite}/${entry}`;
  const mcp = suite === "mcp";
  const result = spawnSync(
    process.execPath,
    [...(mcp ? [`app/${script}`] : ["--import", "tsx", script]), ...suiteArgs],
    { cwd: mcp ? REPO_ROOT : join(REPO_ROOT, "app"), stdio: "inherit" },
  );
  if (result.error) {
    console.error(result.error.message);
  }
  return result.status ?? (result.signal ? 128 + constants.signals[result.signal] : 1);
};

if (import.meta.main) {
  process.exitCode = run(process.argv.slice(2));
}
