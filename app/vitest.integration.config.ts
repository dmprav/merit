import { defineConfig } from "vite-plus";
import { configDefaults } from "vite-plus/test/config";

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
