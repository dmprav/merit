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

export default defineConfig({
  test: {
    allowOnly: false,
    testTimeout: 10000,
    hookTimeout: 15000,
    ...(process.env.MERIT_COVERAGE === "1"
      ? {
          coverage: {
            allowExternal: true,
            autoAttachSubprocess: process.env.MERIT_COVERAGE_BUILT === "1",
            include:
              process.env.MERIT_COVERAGE_INVENTORY === "1"
                ? productCoverageIncludes.map((glob) =>
                    glob.startsWith("app/") ? glob.slice("app/".length) : resolve(REPO_ROOT, glob),
                  )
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
