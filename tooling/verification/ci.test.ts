import { existsSync, globSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";

import { loadConfigFromFile } from "vite-plus";
import { assert, expect, test } from "vite-plus/test";

import { REPO_ROOT } from "../paths.ts";

const loadTasks = async () => {
  const loaded = await loadConfigFromFile(
    { command: "serve", mode: "test" },
    `${REPO_ROOT}/vite.config.ts`,
  );
  const tasks = loaded?.config.run?.tasks;
  assert(tasks);
  return tasks;
};

test("retired CI shortcuts and deferred workflow are removed", async () => {
  const tasks = await loadTasks();
  expect(tasks["ready:ci"]).toBeUndefined();
  expect(tasks["ready:tests:ci"]).toBeUndefined();
  expect(tasks["ready:runtime:ci"]).toBeUndefined();
  expect(existsSync(`${REPO_ROOT}/.github/workflows/deferred.yml`)).toBe(false);

  const browserConfig = await readFile(`${REPO_ROOT}/tooling/testing/browser/config.ts`, "utf8");
  expect(browserConfig).not.toContain("MERIT_BROWSER_RETRIES");
  // One CI retry labels flaky tests; failing on them keeps the gate as strict as no retries.
  expect(browserConfig).toContain("retries: process.env.CI ? 1 : 0");
  expect(browserConfig).toContain("failOnFlakyTests: Boolean(process.env.CI)");
});

test("ready:tests caps package concurrency cleanly", async () => {
  const tasks = await loadTasks();
  expect(tasks["ready:tests"]).toEqual({
    command: "vp run -r --parallel --concurrency-limit 2 test",
    dependsOn: ["ready:build"],
    cache: false,
  });
});

test("main protection requires verification and agent policy from GitHub Actions", async () => {
  const ruleset = JSON.parse(await readFile(`${REPO_ROOT}/.github/rulesets/main.json`, "utf8")) as {
    rules: Array<{
      type: string;
      parameters?: { required_status_checks?: Array<{ context: string; integration_id: number }> };
    }>;
  };

  const requiredChecks = ruleset.rules
    .filter((rule) => rule.type === "required_status_checks")
    .flatMap((rule) => rule.parameters?.required_status_checks ?? []);

  expect(requiredChecks).toContainEqual({ context: "verify", integration_id: 15368 });
  expect(requiredChecks).toContainEqual({ context: "agent-policy", integration_id: 15368 });
});

test("CI verify workflow covers every ready stage and sharded browser suite", async () => {
  const tasks = await loadTasks();
  const ready = tasks.ready;
  assert(ready && typeof ready === "object" && !Array.isArray(ready) && ready.dependsOn);
  const workflow = await readFile(`${REPO_ROOT}/.github/workflows/verify.yml`, "utf8");

  expect(workflow).not.toContain("ready:ci");
  expect(workflow).not.toContain("MERIT_BROWSER_RETRIES");

  // Every stage listed in `ready.dependsOn` must map explicitly to verify.yml jobs.
  const stages = ready.dependsOn.filter((stage): stage is string => typeof stage === "string");
  expect(stages).toHaveLength(ready.dependsOn.length);

  const stageWorkflowChecks: Record<string, string[]> = {
    "ready:static": [
      "vp run --no-cache ready:build",
      "vp run --no-cache --ignore-depends-on ready:static",
    ],
    "ready:tests": [
      "--filter '@merit/*' --filter '!@merit/storybook' test",
      "vp run --no-cache @merit/storybook#test",
    ],
    "ready:runtime": [
      "vp run --no-cache @merit/app#test:integration",
      "vp run --no-cache test:browser:tooling:all",
      'vp run --no-cache test:browser:stories:all "--shard=$CI_SHARD"',
      'vp run --no-cache test:browser:app:all "--shard=$CI_SHARD"',
      'bash tooling/verification/workspace-browser/run-ci-shard.sh "$CI_SHARD"',
    ],
    "ready:tooling": ["vp run --no-cache ready:tooling"],
    "check:security": ["vp run --no-cache check:secrets", "vp run --no-cache check:dependencies"],
  };

  expect(new Set(Object.keys(stageWorkflowChecks))).toEqual(new Set(stages));
  for (const stage of stages) {
    for (const expectedCommand of stageWorkflowChecks[stage] ?? []) {
      expect(workflow).toContain(expectedCommand);
    }
  }
  expect(workflow).toContain("vp run --no-cache test:checks");
  // Advisories block only changes to dependency files; elsewhere they are reported.
  expect(workflow).toContain(
    "continue-on-error: ${{ needs.preflight.outputs.dependencies_changed != 'true' }}",
  );

  // External actions and container images must remain pinned by digest/SHA,
  // across every workflow and local composite action.
  const workflowFiles = readdirSync(`${REPO_ROOT}/.github/workflows`)
    .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
    .sort();
  expect(workflowFiles).toContain("verify.yml");
  expect(workflowFiles).toContain("prune-verifications.yml");
  expect(workflowFiles).toContain("review-packet.yml");
  const workflowContents = await Promise.all(
    workflowFiles.map((name) => readFile(`${REPO_ROOT}/.github/workflows/${name}`, "utf8")),
  );
  const reviewPacketWorkflow = await readFile(
    `${REPO_ROOT}/.github/workflows/review-packet.yml`,
    "utf8",
  );
  expect(
    reviewPacketWorkflow
      .split(/\r?\n/)
      .map((line) => line.replace(/#.*$/, "").trimEnd())
      .filter((line) => line.startsWith("permissions:")),
  ).toEqual(["permissions: {}"]);
  expect(reviewPacketWorkflow).toContain(
    "github.event.pull_request.head.repo.full_name == github.repository",
  );
  expect(reviewPacketWorkflow).toContain("persist-credentials: false");
  expect(reviewPacketWorkflow).toContain("fetch-depth: 0");
  // The screenshot job runs git inside the Playwright container, where the checkout belongs to
  // the runner's user rather than root, so it must trust the workspace before any git call.
  const trustWorkspace = 'git config --global --add safe.directory "$GITHUB_WORKSPACE"';
  const screenshotsJob = reviewPacketWorkflow.slice(
    reviewPacketWorkflow.indexOf("\n  ui-screenshots:"),
    reviewPacketWorkflow.indexOf("\n  cleanup-screenshots:"),
  );
  expect(screenshotsJob).toContain("container: mcr.microsoft.com/playwright:");
  expect(screenshotsJob).toContain(trustWorkspace);
  expect(screenshotsJob.indexOf(trustWorkspace)).toBeLessThan(
    screenshotsJob.indexOf("Set up workspace"),
  );
  // The packet posts through `gh`, which the Playwright image lacks: the job installs a pinned,
  // checksum-verified release before the posting step.
  expect(screenshotsJob).toContain("GH_CLI_SHA256");
  expect(screenshotsJob).toContain("sha256sum -c");
  expect(screenshotsJob.indexOf("sha256sum -c")).toBeLessThan(
    screenshotsJob.indexOf("pr-review-packet.ts --post"),
  );
  const publishStep = screenshotsJob.indexOf("name: Publish screenshots and update Review Packet");
  expect(publishStep).toBeGreaterThan(-1);
  const captureSteps = screenshotsJob.slice(0, publishStep);
  const publication = screenshotsJob.slice(publishStep);
  expect(captureSteps).toContain("pr-screenshot-capture.ts --out");
  expect(captureSteps).not.toContain("GH_TOKEN");
  expect(publication).toContain("if: steps.capture.outputs.captured == 'true'");
  expect(publication).toContain("GH_TOKEN:");
  expect(publication).toContain("pr-screenshots.ts publish --capture-dir");
  const pruneWorkflow = await readFile(
    `${REPO_ROOT}/.github/workflows/prune-verifications.yml`,
    "utf8",
  );
  const pruneLines = pruneWorkflow.split(/\r?\n/).map((line) => line.replace(/#.*$/, "").trimEnd());
  // Top-level permissions must be explicitly empty (`permissions: {}` at column 0).
  const topLevelPermissions = pruneLines.filter((line) => line.startsWith("permissions:"));
  expect(topLevelPermissions).toEqual(["permissions: {}"]);
  // Locate the checkout step under `jobs.prune.steps` and validate its `with:` keys directly.
  const checkoutIdx = pruneLines.findIndex((line) =>
    /^\s+(?:-\s+)?uses:\s+actions\/checkout@[0-9a-f]{40}$/.test(line),
  );
  expect(checkoutIdx).toBeGreaterThan(-1);
  const checkoutIndent = pruneLines[checkoutIdx]?.search(/\S/) ?? 0;
  const checkoutWith = new Map<string, string>();
  let inWithBlock = false;
  let withIndent = -1;
  for (const line of pruneLines.slice(checkoutIdx + 1)) {
    if (!line.trim()) {
      continue;
    }
    const indent = line.search(/\S/);
    if (indent < checkoutIndent || (indent <= checkoutIndent && /^\s*-\s+/.test(line))) {
      break;
    }
    if (!inWithBlock) {
      if (indent === checkoutIndent && /^\s*with:\s*$/.test(line)) {
        inWithBlock = true;
        withIndent = indent;
      }
      continue;
    }
    if (indent <= withIndent) {
      break;
    }
    const kv = /^\s*([a-z0-9-]+):\s*(\S.*)$/.exec(line);
    if (kv?.[1] && kv[2]) {
      checkoutWith.set(kv[1], kv[2].trim());
    }
  }
  expect(checkoutWith.get("persist-credentials")).toBe("false");
  expect(checkoutWith.get("fetch-depth")).toBe("0");
  expect(pruneWorkflow).toMatch(/prune:\n    if: github.ref == 'refs\/heads\/main'/);
  expect(pruneWorkflow).toContain("run-install: false");
  expect(pruneWorkflow).toContain("run: node tooling/agents/publish-pruned-verifications.ts");
  const actionsRoot = `${REPO_ROOT}/.github/actions`;
  const compositeActions = new Map(
    await Promise.all(
      readdirSync(actionsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map(
          async ({ name }) =>
            [name, await readFile(`${actionsRoot}/${name}/action.yml`, "utf8")] as const,
        ),
    ),
  );
  const actionFiles = [...workflowContents, ...compositeActions.values()];
  for (const contents of actionFiles) {
    for (const [, ref] of contents.matchAll(/^[ \t]+(?:-\s+)?uses:[ \t]+["']?([^"'\s#]+)["']?/gm)) {
      assert(ref);
      if (ref.startsWith("./.github/actions/")) {
        expect(existsSync(`${REPO_ROOT}/${ref.slice(2)}/action.yml`)).toBe(true);
      } else if (ref.startsWith("docker://")) {
        expect(ref).toMatch(/@sha256:[0-9a-f]{64}$/);
      } else {
        expect(ref).toMatch(/@[0-9a-f]{40}$/);
      }
    }
    for (const [, image] of contents.matchAll(
      /^[ \t]+(?:container|image):[ \t]+["']?([^"'\s#]+)["']?/gm,
    )) {
      assert(image);
      expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
    }
  }
  const setupWorkspaceAction = compositeActions.get("setup-workspace");
  expect(setupWorkspaceAction).toContain("download-build:");
  // A consumer can only reuse the policy check from its own successful build.
  expect(workflow).toMatch(
    /name: build-outputs\n[\s\S]*?path: \|\n\s+\.git\/pnpm-cache\/lockfile-verified\.jsonl\n/,
  );
  expect(setupWorkspaceAction).not.toContain("actions/cache/restore");
  expect(reviewPacketWorkflow).not.toContain("download-build:");
  const storybookImage = /browser-storybook:[\s\S]*?^\s+container:\s+(\S+)/m.exec(workflow)?.[1];
  assert(storybookImage);
  const visualContainerScript = await readFile(
    `${REPO_ROOT}/tooling/storybook/run-visual-container.ts`,
    "utf8",
  );
  const workspaceImageRecipe = await readFile(
    `${REPO_ROOT}/tooling/verification/workspace-browser/Dockerfile`,
    "utf8",
  );
  expect(workspaceImageRecipe.split("\n")[0]).toBe(`FROM ${storybookImage}`);
  expect(visualContainerScript).toContain(storybookImage);
  expect(reviewPacketWorkflow).toContain(storybookImage);
  expect(reviewPacketWorkflow).toContain("cleanup-screenshots:");

  // Extract top-level job IDs under `jobs:` and ensure the `verify` aggregator awaits all others.
  const jobsBlock = workflow.split(/^jobs:\r?\n/m)[1] ?? "";
  const jobIds = [...jobsBlock.matchAll(/^  ([a-z0-9-]+):\r?$/gm)].map(([, id]) => id);
  expect(jobIds).toContain("verify");

  const verifyBlock = jobsBlock.split(/^  verify:\r?$/m)[1] ?? "";
  const neededJobs = [...verifyBlock.matchAll(/^\s+-\s+([a-z0-9-]+)\r?$/gm)].map(([, id]) => id);
  expect(neededJobs).toEqual(jobIds.filter((id) => id !== "verify"));
  expect(verifyBlock).toContain("if: always()");
  expect(verifyBlock).toContain("uses: actions/checkout@");
  expect(verifyBlock).toContain("persist-credentials: false");
  expect(verifyBlock).toContain("node-version-file: .node-version");
  expect(verifyBlock).toContain("run-install: false");
  expect(verifyBlock).toContain("NEEDS_JSON: ${{ toJSON(needs) }}");
  expect(verifyBlock).toContain("run: node tooling/verification/ci-verify-gate.ts");
});

const UPLOAD_PATHS = /^\s+path:\s*(?:\|\r?\n((?:\s{12}.*\r?\n)+)|(.+))/gm;

const readWorkflow = () => readFile(`${REPO_ROOT}/.github/workflows/verify.yml`, "utf8");

/** Collect inline commands and indented run blocks, including steps that start with run. */
const shellCommands = (workflow: string) => {
  const commands = [];
  let runIndent = Infinity;
  for (const line of workflow.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    if (line.search(/\S/) > runIndent) {
      commands.push(line);
      continue;
    }
    const run = line.match(/^ *(?:- )?run:[ \t]*(.*)$/);
    runIndent = run ? line.indexOf("run:") : Infinity;
    if (run) {
      commands.push(run[1]);
    }
  }
  return commands.join("\n");
};

test.each(
  globSync([".github/workflows/*.{yml,yaml}", ".github/actions/**/action.{yml,yaml}"], {
    cwd: REPO_ROOT,
  }).sort(),
)("%s passes Actions expressions to shell commands through env", async (file) => {
  const contents = await readFile(`${REPO_ROOT}/${file}`, "utf8");
  expect(shellCommands(contents)).not.toContain("${{");
});

const uploadPathsIn = (text: string) =>
  [...text.matchAll(UPLOAD_PATHS)]
    .flatMap(([, block, single]) => (block ?? single ?? "").split(/\r?\n/))
    .map((path) => path.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);

/** The lines of one top-level job, up to the next job key. */
const jobBlock = (workflow: string, job: string) =>
  workflow.split(new RegExp(`^  ${job}:\\r?$`, "m"))[1]?.split(/^  [a-z0-9-]+:\r?$/m)[0] ?? "";

const jobIdsOf = (workflow: string) =>
  [...(workflow.split(/^jobs:\r?\n/m)[1] ?? "").matchAll(/^  ([a-z0-9-]+):\r?$/gm)].flatMap(
    ([, id]) => (id ? [id] : []),
  );

const needsOf = (workflow: string, job: string) =>
  (jobBlock(workflow, job).match(/^ {4}needs:\s*(\[[^\]]+\]|[^\r\n]+)/m)?.[1] ?? "")
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

/** A job's own `if:`, not a step's. */
const jobConditionOf = (workflow: string, job: string) =>
  jobBlock(workflow, job).match(/^ {4}if: (.+)$/m)?.[1] ?? "";

test.each(["browser-demo", "browser-devtools"])(
  "%s has its own PostgreSQL service",
  async (job) => {
    const block = jobBlock(await readWorkflow(), job);
    expect(block).toMatch(/^ {4}container: mcr\.microsoft\.com\/playwright:/m);
    expect(block).toMatch(/^ {4}services:\r?\n {6}postgres:\r?$/m);
    const url = block.match(/^ {4}env:\r?\n {6}TEST_DATABASE_URL: (.+)$/m)?.[1];
    assert(url);
    expect(new URL(url).host).toBe("postgres:5432");
  },
);

test("source integration shards start before build and built-app integration uses its outputs", async () => {
  const workflow = await readWorkflow();
  const integration = jobBlock(workflow, "integration");
  expect(needsOf(workflow, "integration")).toEqual(["preflight"]);
  expect(integration).not.toContain("download-build");
  expect(integration).toContain("shard: [1/3, 2/3, 3/3, workflows]");
  expect(integration).toContain("CI_SHARD: ${{ matrix.shard }}");
  expect(integration).toContain('selection=("--shard=$CI_SHARD")');
  expect(integration).toContain(
    "MERIT_WORKFLOW_COVERAGE: ${{ matrix.shard == 'workflows' && '1' || '0' }}",
  );
  expect(integration).toContain("name: verification-failure-integration-${{ strategy.job-index }}");

  const builtApp = jobBlock(workflow, "built-app-integration");
  expect(needsOf(workflow, "built-app-integration")).toEqual(["preflight", "build"]);
  expect(jobConditionOf(workflow, "built-app-integration")).toBe("needs.build.result == 'success'");
  expect(builtApp).toContain('download-build: "true"');
  expect(builtApp).toContain("vp run --no-cache @merit/app#test:integration --project=built-app");
});

test("workflow coverage selects every integration suite that uses startTestWorker", async () => {
  const pattern = "app/tests/*-temporal.integration.ts";
  const integration = jobBlock(await readWorkflow(), "integration");
  expect(integration).toContain(`selection=("$PWD"/${pattern})`);

  const selected = new Set(globSync(pattern, { cwd: REPO_ROOT }));
  expect(selected.size).toBeGreaterThan(0);
  const otherSuites = globSync(
    "{app/tests,capabilities,foundation,tooling/testing}/**/*.integration.ts",
    {
      cwd: REPO_ROOT,
      exclude: ["**/node_modules/**"],
    },
  ).filter((file) => !selected.has(file));
  const missed = await Promise.all(
    otherSuites.map(async (file) =>
      /\bstartTestWorker\b/u.test(await readFile(`${REPO_ROOT}/${file}`, "utf8")) ? file : null,
    ),
  );
  expect(missed.filter(Boolean), `Name suites using startTestWorker to match ${pattern}`).toEqual(
    [],
  );
});

test("one source integration shard runs credential-free scripted cases through the eval CLI", async () => {
  const workflow = await readWorkflow();
  const integration = jobBlock(workflow, "integration");
  const steps = integration.split("      - name: ");
  const services = steps.findIndex((step) => step.startsWith("Start Compose services"));
  const smoke = steps.findIndex((step) => step.startsWith("Run scripted eval smoke"));
  const failureUpload = steps.find((step) => step.startsWith("Upload failure evidence"));
  expect(services).toBeGreaterThan(0);
  expect(smoke).toBeGreaterThan(services);
  expect(steps[smoke]).toContain("if: matrix.shard == '1/3'");
  expect(steps[smoke]).not.toMatch(/secrets\.|continue-on-error/);
  expect(failureUpload).toContain("if: failure()");
  expect(failureUpload).toContain("include-hidden-files: true");
  expect(failureUpload).toContain(".tmp/evals/*/scripted-*/report.json");
  expect(workflow.match(/^\s+vp run eval .+$/gm)?.map((line) => line.trim())).toEqual([
    "vp run eval mcp --case compose-invite",
    "vp run eval ai-review --case clear-fit",
    "vp run eval assistant --case changed-recipient",
  ]);
});

test("CI always collects Storybook coverage alongside the main build", async () => {
  const workflow = await readWorkflow();
  const storybookOutput = "needs.preflight.outputs.run_storybook";
  expect(jobBlock(workflow, "build")).toContain(`BUILD_STORYBOOK: \${{ ${storybookOutput} }}`);
  expect(jobConditionOf(workflow, "storybook-vitest")).toBe(jobConditionOf(workflow, "build"));
  expect(jobConditionOf(workflow, "browser-storybook")).toContain(`${storybookOutput} == 'true'`);
});

test("CI builds and checks release images selected by the preflight", async () => {
  const workflow = await readWorkflow();
  expect(jobConditionOf(workflow, "release-image")).toBe(
    "needs.preflight.outputs.run_release_image == 'true'",
  );
  const release = jobBlock(workflow, "release-image");
  expect(release).toContain("docker build -t merit:local .");
  expect(release).toContain("python3 -B tooling/deploy/test_release_origin.py");
});

test("CI publishes staged package reports even after package tests fail", async () => {
  const workflow = await readWorkflow();
  // upload-artifact reads the whole tree for a `**` pattern, including node_modules, and hangs.
  expect(uploadPathsIn(workflow).filter((path) => path.startsWith("**"))).toEqual([]);

  const steps = jobBlock(workflow, "package-tests").split("      - name: ");
  const run = steps.findIndex((step) => step.startsWith("Run package unit and component tests"));
  const stage = steps.findIndex((step) => step.startsWith("Stage package test reports"));
  const summary = steps.findIndex((step) => step.startsWith("Publish test summary"));
  const upload = steps.findIndex((step) => step.startsWith("Upload failure evidence"));

  expect(run).toBeGreaterThan(0);
  expect(stage).toBeGreaterThan(run);
  expect(summary).toBeGreaterThan(stage);
  expect(upload).toBeGreaterThan(summary);
  expect(steps[run]).toContain("--outputFile.json=.vitest-report.json");
  expect(steps[run]).toContain("--coverage.allowExternal");
  expect(steps[stage]).toContain("if: always()");
  expect(steps[stage]).toContain("node tooling/verification/ci-stage-package-reports.ts");
  expect(steps[summary]).toContain("if: always()");
  expect(steps[summary]).toContain('ci:summary "Package tests"');
  const uploadStep = steps[upload];
  assert(uploadStep);
  expect(uploadStep).toContain("if: failure()");
  expect(uploadPathsIn(uploadStep)).toEqual(["${{ env.MERIT_CI_REPORT_DIR }}"]);
});

test("CI initializes one report directory per job before tests and failure uploads", async () => {
  const workflow = await readWorkflow();
  const packages = jobBlock(workflow, "package-tests");
  expect(packages).toMatch(/^    steps:\r?\n      - &prepare-test-reports$/m);
  expect(packages).toContain('report_dir="$RUNNER_TEMP/ci-reports"');
  expect(packages).toContain("MERIT_CI_REPORT_DIR=%s");

  for (const job of jobIdsOf(workflow)) {
    const block = jobBlock(workflow, job);
    if (!block.includes("ci:summary")) {
      continue;
    }
    if (job !== "package-tests") {
      expect(block, job).toMatch(/^    steps:\r?\n      - \*prepare-test-reports$/m);
    }
    expect(uploadPathsIn(block), job).toContain("${{ env.MERIT_CI_REPORT_DIR }}");
  }
});

test("CI uploads every Playwright suite's output directory from the job that runs it", async () => {
  const workflow = await readWorkflow();
  // Browser jobs set TMPDIR to the runner's temporary directory, so each suite's traces and
  // screenshots land in `${{ runner.temp }}/<directory>`. A suffixed directory needs a glob.
  const outputSources = {
    "browser-tooling": "tooling/testing/browser/config.ts",
    "browser-storybook": "tooling/storybook/playwright.config.ts",
    "browser-workspace": "app/tests/browser/workspace.playwright.config.ts",
    "browser-demo": "app/tests/demo-browser.ts",
    "browser-devtools": "app/tests/demo-browser.ts",
  };

  for (const [job, source] of Object.entries(outputSources)) {
    const block = jobBlock(workflow, job);
    expect(block, `verify.yml has a ${job} job`).not.toBe("");
    const uploadedDirectories = uploadPathsIn(block)
      .filter((path) => path.startsWith("${{ runner.temp }}/"))
      .map((path) => path.slice("${{ runner.temp }}/".length));
    const text = await readFile(`${REPO_ROOT}/${source}`, "utf8");
    const [, quote, prefix] = text.match(/join\(tmpdir\(\),\s*(["`])([^"`$]+)/) ?? [];
    assert(prefix, `${source} writes Playwright output under tmpdir()`);
    const suffixed = quote === "`" && text.includes(`${prefix}\${`);
    const covered = uploadedDirectories.some((directory) =>
      directory.endsWith("*")
        ? prefix.startsWith(directory.slice(0, -1))
        : !suffixed && directory === prefix,
    );
    expect(covered, `${job} uploads ${source} output (${prefix}${suffixed ? "…" : ""})`).toBe(true);
  }
});

test("docs-only pull requests still check mechanism doc, anchor, and decision references", async () => {
  // Docs-only changes skip the build, but renaming a decision doc can break mechanisms.config.ts.
  expect(jobBlock(await readWorkflow(), "docs-verify")).toContain(
    "vpx tooling/verification/architecture/mechanisms.ts --check",
  );
});

test("pull request checks start only once the verification record passes", async () => {
  const workflow = await readWorkflow();
  const jobIds = jobIdsOf(workflow);

  const preflight = jobBlock(workflow, "preflight");
  const steps = preflight.split("      - name: ");
  const record = steps.findIndex((step) => step.startsWith("Check verification record"));
  const classify = steps.findIndex((step) => step.startsWith("Classify changes"));

  expect(record).toBeGreaterThan(0);
  expect(classify).toBeGreaterThan(record);
  expect(steps[record]).toContain("if: github.event_name == 'pull_request'");
  expect(steps[classify]).not.toContain("if:");

  const waitsForPreflight = (job: string): boolean =>
    needsOf(workflow, job).some((need) => need === "preflight" || waitsForPreflight(need));

  expect(
    jobIds.filter((id) => id !== "preflight" && id !== "verify" && !waitsForPreflight(id)),
  ).toEqual([]);
});

test("no job is skipped by event ahead of checks that gate on implicit success", async () => {
  const workflow = await readWorkflow();
  const jobIds = jobIdsOf(workflow);
  // Without a status function, GitHub prefixes a job's `if:` with `success()`, which is false
  // when any transitive ancestor was skipped. A job skipped on pushes for its event would skip
  // every such check below it on `main`, and `verify` would fail with "no verification path ran".
  const STATUS_FUNCTION = /\b(?:success|failure|always|cancelled)\(\)/;
  const skippedByEvent = jobIds.filter((id) =>
    jobConditionOf(workflow, id).includes("github.event_name"),
  );

  const ancestorsOf = (job: string): string[] =>
    needsOf(workflow, job).flatMap((need) => [need, ...ancestorsOf(need)]);

  const blocked = jobIds.flatMap((id) =>
    STATUS_FUNCTION.test(jobConditionOf(workflow, id))
      ? []
      : [...new Set(ancestorsOf(id))]
          .filter((ancestor) => skippedByEvent.includes(ancestor))
          .map((ancestor) => `${id} is skipped whenever ${ancestor} is`),
  );

  expect(blocked).toEqual([]);
});

test("a review label change reruns only the agent policy, loaded from the base revision", async () => {
  const workflow = await readFile(`${REPO_ROOT}/.github/workflows/agent-policy.yml`, "utf8");
  const verify = await readFile(`${REPO_ROOT}/.github/workflows/verify.yml`, "utf8");
  const lines = workflow.split(/\r?\n/).map((line) => line.replace(/#.*$/, "").trimEnd());

  expect(workflow).toContain(
    "on:\n  pull_request:\n    types: [opened, synchronize, reopened, edited, labeled, unlabeled]\n\n",
  );
  expect(verify).not.toMatch(/\b(?:un)?labeled\b/);
  expect(verify).not.toContain("tooling/verification/agent-policy.ts");

  // Only the agent-policy job, with read-only access under an empty top-level grant.
  expect(lines.filter((line) => line.startsWith("permissions:"))).toEqual(["permissions: {}"]);
  const jobs = lines.slice(lines.indexOf("jobs:") + 1);
  expect(jobs.filter((line) => /^ {2}\S/.test(line))).toEqual(["  agent-policy:"]);
  const permissions = lines.slice(lines.indexOf("    permissions:") + 1);
  expect(permissions.slice(0, 4)).toEqual([
    "      contents: read",
    "      issues: read",
    "      pull-requests: read",
    "    steps:",
  ]);
  expect(workflow).toContain("persist-credentials: false");

  const policy = jobBlock(workflow, "agent-policy");
  expect(policy).toContain("PR_BASE_SHA: ${{ github.event.pull_request.base.sha }}");
  for (const file of ["agent-policy.ts", "verification-record.ts"]) {
    expect(policy).toContain(
      `git show "\${PR_BASE_SHA}:tooling/verification/${file}" > "$trusted_dir/${file}"`,
    );
  }
  expect(policy).toContain('node "$trusted_dir/agent-policy.ts"');
});

test("browser jobs pass the classified coverage and shards to their runners", async () => {
  const workflow = await readWorkflow();
  const preflight = jobBlock(workflow, "preflight");
  expect(preflight).toContain("run_cross_browser: ${{ steps.filter.outputs.run_cross_browser }}");
  expect(preflight).toContain("storybook_shards: ${{ steps.filter.outputs.storybook_shards }}");
  expect(preflight).toContain("demo_shards: ${{ steps.filter.outputs.demo_shards }}");
  expect(preflight).toContain("workspace_shards: ${{ steps.filter.outputs.workspace_shards }}");

  const classifyStep = preflight.split("      - name: Classify changes")[1] ?? "";
  expect(classifyStep).toContain(
    "PR_LABELS_JSON: ${{ toJSON(github.event.pull_request.labels.*.name) }}",
  );

  const toolingJob = jobBlock(workflow, "browser-tooling");
  const crossBrowserEnv =
    "MERIT_CI_CROSS_BROWSER: ${{ needs.preflight.outputs.run_cross_browser }}";
  expect(toolingJob).toContain(crossBrowserEnv);

  for (const [job, shardsOutput] of [
    ["browser-storybook", "storybook_shards"],
    ["browser-demo", "demo_shards"],
    ["browser-workspace", "workspace_shards"],
  ] as const) {
    const block = jobBlock(workflow, job);
    expect(block).toContain(`shard: \${{ fromJson(needs.preflight.outputs.${shardsOutput}) }}`);
    expect(block).toContain(crossBrowserEnv);
  }

  expect(jobBlock(workflow, "browser-devtools")).toContain(crossBrowserEnv);
});

test("the DevTools check runs once from source with the same app selection as demo preview", async () => {
  const workflow = await readWorkflow();
  const demo = jobBlock(workflow, "browser-demo");
  const devtools = jobBlock(workflow, "browser-devtools");
  expect(needsOf(workflow, "browser-devtools")).toEqual(["preflight"]);
  expect(jobConditionOf(workflow, "browser-devtools")).toBe(
    jobConditionOf(workflow, "browser-demo"),
  );
  expect(demo).toContain('MERIT_DEMO_PREBUILT: "1"');
  expect(demo).not.toContain("devtools.demo.spec.ts");
  expect(devtools).not.toMatch(/strategy:|matrix\.|download-build:/);
  expect(devtools).toContain('MERIT_DEMO_PREBUILT: "0"');
  expect(devtools).toContain("vp run --no-cache test:browser:app:all devtools.demo.spec.ts");
  expect(devtools).toContain("name: verification-failure-devtools");
});

test("the workspace browser runner forwards coverage and shard to the checked-out image", async () => {
  const workflow = await readWorkflow();
  const workspaceJob = jobBlock(workflow, "browser-workspace");
  const coverage = jobBlock(workflow, "coverage");
  const runner = await readFile(
    `${REPO_ROOT}/tooling/verification/workspace-browser/run-ci-shard.sh`,
    "utf8",
  );
  expect(workspaceJob).toContain("CI_SHARD: ${{ matrix.shard }}");
  expect(jobConditionOf(workflow, "browser-workspace")).toBe("needs.build.result == 'success'");
  expect(needsOf(workflow, "coverage")).toContain("browser-workspace");
  expect(workspaceJob).toContain("name: coverage-workspace-${{ strategy.job-index }}");
  expect(coverage).toContain(
    "WORKSPACE_COVERAGE_SHARDS: ${{ needs.preflight.outputs.workspace_shards }}",
  );
  expect(workspaceJob).toContain(
    'bash tooling/verification/workspace-browser/run-ci-shard.sh "$CI_SHARD"',
  );
  expect(runner).toContain(
    "docker build -t merit-workspace-browser tooling/verification/workspace-browser",
  );
  expect(runner).not.toContain("ghcr.io");
  expect(runner).toContain("-e MERIT_BROWSER_COVERAGE_REPORT");
  expect(runner).toContain("-e MERIT_CI_CROSS_BROWSER -e MERIT_CI_REPORT_DIR");
  expect(runner).toContain('-v "$RUNNER_TEMP:$RUNNER_TEMP"');
  expect(runner).toContain('vp run --no-cache @merit/app#test:workspace:all "--shard=$shard"');
});
