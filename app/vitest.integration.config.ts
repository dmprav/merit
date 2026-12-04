import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";

import { defineConfig } from "vite-plus";
import { configDefaults } from "vite-plus/test/config";

import { REPO_ROOT } from "../tooling/paths";
import { productCoverageExcludes, productCoverageIncludes } from "../tooling/verification/coverage";

const builtAppTests = [
  "tests/local-workspace.integration.ts",
  "tests/production-startup.integration.ts",
  "tests/server-telemetry.integration.ts",
];

const workflowCoveragePath =
  process.env.MERIT_COVERAGE === "1" ? `.tmp/workflow-coverage/${process.pid}` : undefined;
const workflowCoverageDir = workflowCoveragePath
  ? resolve(import.meta.dirname, workflowCoveragePath)
  : undefined;
if (workflowCoverageDir) {
  mkdirSync(workflowCoverageDir, { recursive: true });
  process.once("exit", () => rmSync(workflowCoverageDir, { recursive: true, force: true }));
}

export default defineConfig({
  test: {
    allowOnly: false,
    testTimeout: 10000,
    hookTimeout: 15000,
    ...(workflowCoverageDir
      ? {
          env: { MERIT_WORKFLOW_COVERAGE_DIRECTORY: workflowCoverageDir },
          coverage: {
            allowExternal: true,
            autoAttachSubprocess: true,
            include:
              process.env.MERIT_COVERAGE_INVENTORY === "1"
                ? [
                    ...productCoverageIncludes.map((glob) =>
                      glob.startsWith("app/")
                        ? glob.slice("app/".length)
                        : resolve(REPO_ROOT, glob),
                    ),
                    `${workflowCoveragePath}/*.js`,
                  ]
                : undefined,
            exclude: productCoverageExcludes,
          },
        }
      : {}),
    projects: [
      {
        extends: true,
        test: {
          name: "source",
          include: [
            "tests/**/*.integration.ts",
            "../capabilities/*/business/tests/**/*.integration.ts",
            "../capabilities/access/tests/**/*.integration.ts",
            "../foundation/*/tests/**/*.integration.ts",
            "../tooling/testing/database/**/*.integration.ts",
          ],
          exclude: [...configDefaults.exclude, ...builtAppTests],
        },
      },
      { extends: true, test: { name: "built-app", include: builtAppTests } },
    ],
  },
});
