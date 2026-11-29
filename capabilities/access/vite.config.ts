import { defineConfig } from "vite-plus";

import { coverageDefaults } from "../../tooling/verification/coverage";
import { packageIntegrationTask } from "../../tooling/verification/package-integration-task";

export default defineConfig({
  run: {
    tasks: {
      "test:integration": packageIntegrationTask("../../app"),
      test: {
        command: "vp test --coverage",
        cache: { input: [{ auto: true }, "!coverage/**"] },
      },
    },
  },
  test: {
    allowOnly: false,
    include: ["src/**/*.test.ts"],
    coverage: {
      ...coverageDefaults,
      include: ["src/domain/**/*.ts"],
      exclude: ["**/*.test.ts"],
    },
  },
});
