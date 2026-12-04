import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";

import { loadConfigFromFile } from "vite-plus";
import { assert, expect, test } from "vite-plus/test";
import { parse } from "yaml";
import { z } from "zod";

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

// Inspect only the Actions fields these tests rely on. GitHub validates the full workflow syntax.
const stringMap = z.record(z.string(), z.string());
const scalarMap = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));
const actionInputs = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()]).transform(String),
);
const stepSchema = z.object({
  id: z.string().optional(),
  uses: z.string().optional(),
  run: z.string().optional(),
  if: z.string().optional(),
  with: actionInputs.default({}),
  env: scalarMap.default({}),
  "continue-on-error": z.union([z.boolean(), z.string()]).optional(),
});
const imageSchema = z.object({ image: z.string() });
const jobSchema = z.object({
  uses: z.string().optional(),
  needs: z.union([z.string(), z.array(z.string())]).default([]),
  if: z.string().optional(),
  permissions: z.unknown().optional(),
  steps: z.array(stepSchema).default([]),
  container: z.union([z.string(), imageSchema]).optional(),
  services: z.record(z.string(), imageSchema).default({}),
  env: scalarMap.default({}),
  outputs: stringMap.default({}),
  strategy: z.object({ matrix: z.unknown().optional() }).optional(),
});
const workflowSchema = z.object({
  on: z.union([
    z.string(),
    z.array(z.string()),
    z.object({ pull_request: z.object({ types: z.array(z.string()).optional() }).nullish() }),
  ]),
  permissions: z.unknown().optional(),
  jobs: z.record(z.string(), jobSchema),
});
const actionSchema = z.object({
  inputs: z.record(z.string(), z.unknown()).default({}),
  runs: z.object({ steps: z.array(stepSchema).default([]), image: z.string().optional() }),
});

type Job = z.infer<typeof jobSchema>;

type Step = z.infer<typeof stepSchema>;

type Jobs = Record<string, Job>;

const readYaml = async (path: string): Promise<unknown> =>
  parse(await readFile(`${REPO_ROOT}/.github/${path}`, "utf8"), { version: "1.2" });

const readWorkflow = async (file = "verify.yml") =>
  workflowSchema.parse(await readYaml(`workflows/${file}`));

const actionFile = (name: string) => {
  const path = `actions/${name}/action.yml`;
  return existsSync(`${REPO_ROOT}/.github/${path}`) ? path : `actions/${name}/action.yaml`;
};

const readAction = async (name: string) => actionSchema.parse(await readYaml(actionFile(name)));

const jobIn = (jobs: Jobs, id: string) => {
  const job = jobs[id];
  assert(job, `Missing job ${id}`);
  return job;
};

const usesAction = (step: Step, action: string) => step.uses?.split("@")[0] === action;

const actionStep = (job: Job, action: string) => {
  const step = job.steps.find((step) => usesAction(step, action));
  assert(step, `Missing step using ${action}`);
  return step;
};

const commandStep = (job: Job, command: string) => {
  const step = job.steps.find((step) =>
    step.run
      ?.split(/\r?\n/)
      .some((line) => !line.trimStart().startsWith("#") && line.includes(command)),
  );
  assert(step, `Missing step running ${command}`);
  return step;
};

const needsOf = (job: Job) => new Set(typeof job.needs === "string" ? [job.needs] : job.needs);

const containerImage = (job: Job) =>
  typeof job.container === "string" ? job.container : job.container?.image;

const SETUP_WORKSPACE = "./.github/actions/setup-workspace";
const UPLOAD_EVIDENCE = "./.github/actions/upload-failure-evidence";

const uploadsIn = (job: Job) =>
  job.steps.filter(
    (step) => usesAction(step, "actions/upload-artifact") || usesAction(step, UPLOAD_EVIDENCE),
  );

const uploadPaths = (step: Step) => {
  const path = step.with.path;
  assert(path, `Missing path on ${step.uses}`);
  return path
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
};

test("CI verify workflow covers every ready stage and sharded browser suite", async () => {
  const tasks = await loadTasks();
  const ready = tasks.ready;
  assert(ready && typeof ready === "object" && !Array.isArray(ready) && ready.dependsOn);
  const { jobs } = await readWorkflow();
  const packageTests = jobIn(jobs, "package-tests");
  const workspaceRunner =
    'bash tooling/verification/workspace-browser/run-ci-shard.sh "$WORKSPACE_BROWSER_SHARD"';
  const stageCommands = {
    "ready:static": [
      ["build", "vp run --no-cache ready:build"],
      ["static-checks", "vp run --no-cache --ignore-depends-on ready:static"],
    ],
    "ready:tests": [
      ["package-tests", '"${filters[@]}" test'],
      ["storybook-vitest", "vp run --no-cache @merit/storybook#test"],
    ],
    "ready:runtime": [
      ["integration", "vp run --no-cache @merit/app#test:integration"],
      ["browser-tooling", "vp run --no-cache test:browser:tooling:all"],
      [
        "browser-storybook",
        "vp run --no-cache test:browser:stories:all --shard=${{ matrix.shard }}",
      ],
      ["browser-demo", "vp run --no-cache test:browser:app:all --shard=${{ matrix.shard }}"],
      ["browser-workspace", workspaceRunner],
    ],
    "ready:tooling": [["tooling-self-tests", "vp run --no-cache ready:tooling"]],
    "check:security": [
      ["security-checks", "vp run --no-cache check:secrets"],
      ["security-checks", "vp run --no-cache check:dependencies"],
    ],
  } as const;

  expect(new Set(Object.keys(stageCommands))).toEqual(new Set(ready.dependsOn));
  for (const commands of Object.values(stageCommands)) {
    for (const [job, command] of commands) {
      commandStep(jobIn(jobs, job), command);
    }
  }
  for (const job of Object.values(jobs)) {
    expect(job.env).not.toHaveProperty("MERIT_BROWSER_RETRIES");
    for (const step of job.steps) {
      expect(step.env).not.toHaveProperty("MERIT_BROWSER_RETRIES");
      expect(step.run ?? "").not.toContain("ready:ci");
    }
  }
  expect(commandStep(packageTests, '"${filters[@]}" test').env.PACKAGE_FILTERS).toBe(
    "${{ needs.preflight.outputs.package_filters }}",
  );
  commandStep(jobIn(jobs, "tooling-self-tests"), "vp run --no-cache test:checks");
  // Advisories block only changes to dependency files; elsewhere they are reported.
  const audit = commandStep(jobIn(jobs, "security-checks"), "vp run --no-cache check:dependencies");
  expect(audit["continue-on-error"]).toBe(
    "${{ needs.preflight.outputs.dependencies_changed != 'true' }}",
  );
});

test("external Actions and job container images are pinned", async () => {
  const files = readdirSync(`${REPO_ROOT}/.github/workflows`).filter((name) =>
    /\.ya?ml$/.test(name),
  );
  const workflows = await Promise.all(files.map(readWorkflow));
  const actions = readdirSync(`${REPO_ROOT}/.github/actions`, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const metadata = await Promise.all(actions.map(readAction));
  const jobs = workflows.flatMap(({ jobs }) => Object.values(jobs));
  const uses = [
    ...jobs,
    ...jobs.flatMap((job) => job.steps),
    ...metadata.flatMap((action) => action.runs.steps),
  ].flatMap(({ uses }) => uses ?? []);
  for (const ref of uses) {
    if (ref.startsWith("./.github/actions/")) {
      expect(actions).toContain(ref.slice("./.github/actions/".length));
    } else if (ref.startsWith("./.github/workflows/")) {
      expect(files).toContain(ref.slice("./.github/workflows/".length));
    } else if (ref.startsWith("docker://")) {
      expect(ref).toMatch(/@sha256:[0-9a-f]{64}$/);
    } else {
      expect(ref).toMatch(/@[0-9a-f]{40}$/);
    }
  }
  for (const job of jobs) {
    const images = [containerImage(job), ...Object.values(job.services).map(({ image }) => image)];
    for (const image of images) {
      if (image !== undefined) {
        expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
      }
    }
  }
  for (const { runs } of metadata) {
    if (runs.image?.startsWith("docker://")) {
      expect(runs.image).toMatch(/@sha256:[0-9a-f]{64}$/);
    }
  }
});

test("the pruning workflow runs only on main using repository history and no install", async () => {
  const workflow = await readWorkflow("prune-verifications.yml");
  const job = jobIn(workflow.jobs, "prune");
  expect(workflow.permissions).toEqual({});
  expect(job.if).toBe("github.ref == 'refs/heads/main'");
  expect(actionStep(job, "actions/checkout").with).toMatchObject({
    "persist-credentials": "false",
    "fetch-depth": "0",
  });
  expect(actionStep(job, "voidzero-dev/setup-vp").with["run-install"]).toBe("false");
  commandStep(job, "node tooling/agents/publish-pruned-verifications.ts");
});

test("review screenshots capture without the publishing token and post only captured results", async () => {
  const workflow = await readWorkflow("review-packet.yml");
  const job = jobIn(workflow.jobs, "ui-screenshots");
  expect(workflow.permissions).toEqual({});
  for (const id of ["review-packet", "ui-screenshots", "cleanup-screenshots"]) {
    expect(jobIn(workflow.jobs, id).if).toContain(
      "github.event.pull_request.head.repo.full_name == github.repository",
    );
  }
  expect(actionStep(job, "actions/checkout").with).toMatchObject({
    "persist-credentials": "false",
    "fetch-depth": "0",
  });

  // Git runs as root in the Playwright container and must trust the runner-owned checkout.
  const trust = commandStep(job, 'git config --global --add safe.directory "$GITHUB_WORKSPACE"');
  expect(job.steps.indexOf(trust)).toBeLessThan(
    job.steps.indexOf(actionStep(job, SETUP_WORKSPACE)),
  );
  const install = commandStep(job, "sha256sum -c");
  expect(install.env.GH_CLI_SHA256).toMatch(/^[a-f0-9]{64}$/);
  const capture = commandStep(job, "pr-screenshot-capture.ts --out");
  const publish = commandStep(job, "pr-screenshots.ts publish --capture-dir");
  const publishIndex = job.steps.indexOf(publish);
  expect(job.steps.indexOf(install)).toBeLessThan(publishIndex);
  expect(job.steps.indexOf(capture)).toBeLessThan(publishIndex);
  expect(job.env).not.toHaveProperty("GH_TOKEN");
  for (const step of job.steps.slice(0, publishIndex)) {
    expect(step.env).not.toHaveProperty("GH_TOKEN");
  }
  expect(capture.id).toBe("capture");
  expect(publish.if).toBe("steps.capture.outputs.captured == 'true'");
  expect(publish.env.GH_TOKEN).toBe("${{ github.token }}");
  expect(publish.run).toContain("pr-review-packet.ts --post");
});

test("the lockfile verdict comes from the current successful build", async () => {
  const [{ jobs }, review, setup] = await Promise.all([
    readWorkflow(),
    readWorkflow("review-packet.yml"),
    readAction("setup-workspace"),
  ]);
  const buildOutputs = uploadsIn(jobIn(jobs, "build")).find(
    (step) => step.with.name === "build-outputs",
  );
  assert(buildOutputs, "Missing build-outputs artifact");
  expect(uploadPaths(buildOutputs)).toContain(".git/pnpm-cache/lockfile-verified.jsonl");
  expect(setup.inputs).toHaveProperty("download-build");
  expect(setup.runs.steps.some((step) => usesAction(step, "actions/cache/restore"))).toBe(false);
  for (const job of Object.values(review.jobs)) {
    for (const step of job.steps.filter((step) => usesAction(step, SETUP_WORKSPACE))) {
      expect(step.with).not.toHaveProperty("download-build");
    }
  }
});

test("the browser checks and review screenshots use the same Playwright image", async () => {
  const [{ jobs }, review, visualScript, dockerfile] = await Promise.all([
    readWorkflow(),
    readWorkflow("review-packet.yml"),
    readFile(`${REPO_ROOT}/tooling/storybook/run-visual-container.ts`, "utf8"),
    readFile(`${REPO_ROOT}/tooling/verification/workspace-browser/Dockerfile`, "utf8"),
  ]);
  const image = containerImage(jobIn(jobs, "browser-storybook"));
  assert(image);
  expect(image).toMatch(/^mcr\.microsoft\.com\/playwright:/);
  expect(dockerfile.split("\n")[0]).toBe(`FROM ${image}`);
  expect(visualScript).toContain(image);
  expect(containerImage(jobIn(review.jobs, "ui-screenshots"))).toBe(image);
});

test("the required verify job checks every other job's result without installing dependencies", async () => {
  const { jobs } = await readWorkflow();
  const verify = jobIn(jobs, "verify");
  expect(needsOf(verify)).toEqual(new Set(Object.keys(jobs).filter((id) => id !== "verify")));
  expect(verify.if).toBe("always()");
  expect(actionStep(verify, "actions/checkout").with["persist-credentials"]).toBe("false");
  expect(actionStep(verify, "voidzero-dev/setup-vp").with).toMatchObject({
    "node-version-file": ".node-version",
    "run-install": "false",
  });
  expect(commandStep(verify, "node tooling/verification/ci-verify-gate.ts").env.NEEDS_JSON).toBe(
    "${{ toJSON(needs) }}",
  );
});

test.each(["browser-demo", "browser-devtools"])("%s has its own PostgreSQL service", async (id) => {
  const { jobs } = await readWorkflow();
  const job = jobIn(jobs, id);
  expect(containerImage(job)).toMatch(/^mcr\.microsoft\.com\/playwright:/);
  expect(job.services).toHaveProperty("postgres");
  const url = job.env.TEST_DATABASE_URL;
  assert(typeof url === "string");
  expect(new URL(url).host).toBe("postgres:5432");
});

test("source integration shards start before build and built-app integration uses its outputs", async () => {
  const { jobs } = await readWorkflow();
  const integration = jobIn(jobs, "integration");
  expect(needsOf(integration)).toEqual(new Set(["preflight"]));
  expect(actionStep(integration, SETUP_WORKSPACE).with).not.toHaveProperty("download-build");
  expect(integration.strategy?.matrix).toMatchObject({ shard: ["1/3", "2/3", "3/3"] });
  commandStep(integration, "--project=source --shard=${{ matrix.shard }}");
  expect(uploadsIn(integration).map((step) => step.with.name)).toContain(
    "verification-failure-integration-${{ strategy.job-index }}",
  );

  const builtApp = jobIn(jobs, "built-app-integration");
  expect(needsOf(builtApp)).toEqual(new Set(["preflight", "build"]));
  expect(builtApp.if).toBe(integration.if);
  expect(actionStep(builtApp, SETUP_WORKSPACE).with["download-build"]).toBe("true");
  commandStep(builtApp, "vp run --no-cache @merit/app#test:integration --project=built-app");
});

test("one source integration shard runs credential-free scripted cases through the eval CLI", async () => {
  const { jobs } = await readWorkflow();
  const integration = jobIn(jobs, "integration");
  const services = commandStep(integration, "docker compose up");
  const smoke = commandStep(integration, "vp run eval ");
  expect(integration.steps.indexOf(smoke)).toBeGreaterThan(integration.steps.indexOf(services));
  expect(smoke.if).toBe("matrix.shard == '1/3'");
  expect(smoke["continue-on-error"]).toBeUndefined();
  expect(JSON.stringify(smoke)).not.toContain("secrets.");
  const failureUpload = actionStep(integration, UPLOAD_EVIDENCE);
  expect(failureUpload.if).toBe("failure()");
  expect(failureUpload.with["include-hidden-files"]).toBe("true");
  expect(uploadPaths(failureUpload)).toContain(".tmp/evals/*/scripted-*/report.json");
  const commands = Object.values(jobs)
    .flatMap((job) => job.steps)
    .flatMap((step) => step.run?.split(/\r?\n/).map((line) => line.trim()) ?? [])
    .filter((line) => line.startsWith("vp run eval "));
  expect(commands).toEqual([
    "vp run eval mcp --case compose-invite",
    "vp run eval ai-review --case clear-fit",
    "vp run eval assistant --case changed-recipient",
  ]);
});

test("CI uses one Storybook selection for the build and both test jobs", async () => {
  const { jobs } = await readWorkflow();
  const output = "needs.preflight.outputs.run_storybook";
  expect(
    commandStep(jobIn(jobs, "build"), "vp run --no-cache ready:build").env.BUILD_STORYBOOK,
  ).toBe(`\${{ ${output} }}`);
  for (const id of ["storybook-vitest", "browser-storybook"]) {
    expect(jobIn(jobs, id).if).toContain(`${output} == 'true'`);
  }
});

test("CI builds and checks release images selected by the preflight", async () => {
  const { jobs } = await readWorkflow();
  const release = jobIn(jobs, "release-image");
  expect(release.if).toBe("needs.preflight.outputs.run_release_image == 'true'");
  commandStep(release, "docker build -t merit:local .");
  commandStep(release, "python3 -B tooling/deploy/test_release_origin.py");
});

test("CI artifact uploads avoid globs that scan the entire workspace", async () => {
  const { jobs } = await readWorkflow();
  const paths = Object.values(jobs).flatMap(uploadsIn).flatMap(uploadPaths);
  // upload-artifact walks node_modules for a workspace-wide glob and hangs.
  expect(paths.filter((path) => path.startsWith("**"))).toEqual([]);
});

test("CI publishes staged package reports even after package tests fail", async () => {
  const { jobs } = await readWorkflow();
  const job = jobIn(jobs, "package-tests");
  const run = commandStep(job, "--outputFile.json=.vitest-report.json");
  const stage = commandStep(job, "node tooling/verification/ci-stage-package-reports.ts");
  const summary = commandStep(job, 'ci:summary "Package tests"');
  const upload = actionStep(job, UPLOAD_EVIDENCE);
  expect(job.steps.indexOf(run)).toBeLessThan(job.steps.indexOf(stage));
  expect(job.steps.indexOf(stage)).toBeLessThan(job.steps.indexOf(summary));
  expect(job.steps.indexOf(summary)).toBeLessThan(job.steps.indexOf(upload));
  expect(stage.if).toBe("always()");
  expect(stage.run).toContain('export MERIT_CI_REPORT_DIR="$RUNNER_TEMP/ci-reports"');
  expect(stage.run).toContain('echo "MERIT_CI_REPORT_DIR=$MERIT_CI_REPORT_DIR" >> "$GITHUB_ENV"');
  expect(summary.if).toBe("always()");
  expect(upload.if).toBe("failure()");
  expect(uploadPaths(upload)).toEqual(["${{ env.MERIT_CI_REPORT_DIR }}"]);
});

test("CI uploads every Playwright suite's output directory from the job that runs it", async () => {
  const { jobs } = await readWorkflow();
  // TMPDIR points to runner.temp. A suite that adds a suffix needs a glob.
  const outputSources = {
    "browser-tooling": "tooling/testing/browser/config.ts",
    "browser-storybook": "tooling/storybook/playwright.config.ts",
    "browser-workspace": "app/tests/browser/workspace.playwright.config.ts",
    "browser-demo": "app/tests/demo-browser.ts",
    "browser-devtools": "app/tests/demo-browser.ts",
  };
  for (const [id, source] of Object.entries(outputSources)) {
    const uploadedDirectories = uploadsIn(jobIn(jobs, id))
      .flatMap(uploadPaths)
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
    expect(covered, `${id} uploads ${source} output (${prefix}${suffixed ? "…" : ""})`).toBe(true);
  }
});

test("docs-only pull requests still check mechanism doc, anchor, and decision references", async () => {
  const { jobs } = await readWorkflow();
  commandStep(
    jobIn(jobs, "docs-verify"),
    "vpx tooling/verification/architecture/mechanisms.ts --check",
  );
});

const ancestorsOf = (jobs: Jobs, id: string, visited = new Set<string>()) => {
  for (const dependency of needsOf(jobIn(jobs, id))) {
    if (!visited.has(dependency)) {
      visited.add(dependency);
      ancestorsOf(jobs, dependency, visited);
    }
  }
  return visited;
};

test("pull request checks start only once the verification record passes", async () => {
  const { jobs } = await readWorkflow();
  const preflight = jobIn(jobs, "preflight");
  const record = commandStep(preflight, "node tooling/verification/verification-record.ts");
  const classify = commandStep(preflight, "node tooling/verification/ci-changes.ts");
  expect(preflight.steps.indexOf(record)).toBeLessThan(preflight.steps.indexOf(classify));
  expect(record.if).toBe("github.event_name == 'pull_request'");
  expect(classify.if).toBeUndefined();
  const downstream = Object.keys(jobs).filter((id) => id !== "preflight" && id !== "verify");
  expect(downstream.filter((id) => !ancestorsOf(jobs, id).has("preflight"))).toEqual([]);
});

test("no job is skipped by event ahead of checks that gate on implicit success", async () => {
  const { jobs } = await readWorkflow();
  // GitHub adds success() when there is no status function. A skipped ancestor then skips its dependents.
  const statusFunction = /\b(?:success|failure|always|cancelled)\(\)/;
  const skippedByEvent = Object.keys(jobs).filter((id) =>
    jobIn(jobs, id).if?.includes("github.event_name"),
  );
  const blocked = Object.entries(jobs).flatMap(([id, job]) =>
    statusFunction.test(job.if ?? "")
      ? []
      : skippedByEvent
          .filter((ancestor) => ancestorsOf(jobs, id).has(ancestor))
          .map((ancestor) => `${id} is skipped whenever ${ancestor} is`),
  );
  expect(blocked).toEqual([]);
});

test("a review label change reruns only the agent policy, loaded from the base revision", async () => {
  const [workflow, verify] = await Promise.all([readWorkflow("agent-policy.yml"), readWorkflow()]);

  const pullRequestTypes = (trigger: typeof workflow.on) =>
    typeof trigger === "object" && !Array.isArray(trigger)
      ? (trigger.pull_request?.types ?? [])
      : [];

  expect(new Set(pullRequestTypes(workflow.on))).toEqual(
    new Set(["opened", "synchronize", "reopened", "edited", "labeled", "unlabeled"]),
  );
  expect(pullRequestTypes(verify.on)).not.toContain("labeled");
  expect(pullRequestTypes(verify.on)).not.toContain("unlabeled");
  for (const job of Object.values(verify.jobs)) {
    for (const step of job.steps) {
      expect(step.run ?? "").not.toContain("tooling/verification/agent-policy.ts");
    }
  }

  expect(workflow.permissions).toEqual({});
  expect(Object.keys(workflow.jobs)).toEqual(["agent-policy"]);
  const policy = jobIn(workflow.jobs, "agent-policy");
  expect(policy.permissions).toEqual({ contents: "read", issues: "read", "pull-requests": "read" });
  expect(actionStep(policy, "actions/checkout").with["persist-credentials"]).toBe("false");
  const run = commandStep(policy, 'node "$trusted_dir/agent-policy.ts"');
  expect(run.env.PR_BASE_SHA).toBe("${{ github.event.pull_request.base.sha }}");
  for (const file of ["agent-policy.ts", "verification-record.ts"]) {
    expect(run.run).toContain(
      `git show "\${PR_BASE_SHA}:tooling/verification/${file}" > "$trusted_dir/${file}"`,
    );
  }
});

test("browser jobs pass the classified coverage and shards to their runners", async () => {
  const { jobs } = await readWorkflow();
  const preflight = jobIn(jobs, "preflight");
  for (const output of [
    "run_cross_browser",
    "storybook_shards",
    "demo_shards",
    "workspace_shards",
  ]) {
    expect(preflight.outputs[output]).toBe(`\${{ steps.filter.outputs.${output} }}`);
  }
  const classify = commandStep(preflight, "node tooling/verification/ci-changes.ts");
  expect(classify.id).toBe("filter");
  expect(classify.env.PR_LABELS_JSON).toBe(
    "${{ toJSON(github.event.pull_request.labels.*.name) }}",
  );

  const crossBrowserEnv = "${{ needs.preflight.outputs.run_cross_browser }}";
  for (const [id, command, shardsOutput] of [
    ["browser-tooling", "test:browser:tooling:all", null],
    ["browser-storybook", "test:browser:stories:all", "storybook_shards"],
    ["browser-demo", "test:browser:app:all", "demo_shards"],
    ["browser-workspace", "run-ci-shard.sh", "workspace_shards"],
    ["browser-devtools", "test:browser:app:all", null],
  ] as const) {
    const job = jobIn(jobs, id);
    expect(commandStep(job, command).env.MERIT_CI_CROSS_BROWSER).toBe(crossBrowserEnv);
    if (shardsOutput) {
      expect(job.strategy?.matrix).toMatchObject({
        shard: `\${{ fromJson(needs.preflight.outputs.${shardsOutput}) }}`,
      });
    }
  }
});

test("the DevTools check runs once from source with the same app selection as demo preview", async () => {
  const { jobs } = await readWorkflow();
  const demo = jobIn(jobs, "browser-demo");
  const devtools = jobIn(jobs, "browser-devtools");
  expect(needsOf(devtools)).toEqual(new Set(["preflight"]));
  expect(devtools.if).toBe(demo.if);
  expect(commandStep(demo, "test:browser:app:all").env.MERIT_DEMO_PREBUILT).toBe("1");
  expect(demo.steps.some((step) => step.run?.includes("devtools.demo.spec.ts"))).toBe(false);
  expect(devtools.strategy).toBeUndefined();
  expect(actionStep(devtools, SETUP_WORKSPACE).with).not.toHaveProperty("download-build");
  expect(JSON.stringify(devtools.steps)).not.toContain("matrix.");
  const run = commandStep(devtools, "vp run --no-cache test:browser:app:all devtools.demo.spec.ts");
  expect(run.env.MERIT_DEMO_PREBUILT).toBe("0");
  expect(uploadsIn(devtools).map((step) => step.with.name)).toContain(
    "verification-failure-devtools",
  );
});

test("the workspace browser runner forwards coverage and shard to the checked-out image", async () => {
  const { jobs } = await readWorkflow();
  const runner = await readFile(
    `${REPO_ROOT}/tooling/verification/workspace-browser/run-ci-shard.sh`,
    "utf8",
  );
  const command =
    'bash tooling/verification/workspace-browser/run-ci-shard.sh "$WORKSPACE_BROWSER_SHARD"';
  expect(commandStep(jobIn(jobs, "browser-workspace"), command).env.WORKSPACE_BROWSER_SHARD).toBe(
    "${{ matrix.shard }}",
  );
  expect(runner).toContain(
    "docker build -t merit-workspace-browser tooling/verification/workspace-browser",
  );
  expect(runner).not.toContain("ghcr.io");
  expect(runner).toContain("-e MERIT_CI_CROSS_BROWSER");
  expect(runner).toContain('vp run --no-cache @merit/app#test:workspace:all "--shard=$shard"');
});
