import { defineConfig } from "vite-plus";

import { coreCoverage } from "../../../tooling/verification/coverage";
import { packageIntegrationTask } from "../../../tooling/verification/package-integration-task";
import { typecheckTask } from "../../../tooling/verification/typecheck";

export default defineConfig({
  run: {
    tasks: {
      "test:integration": packageIntegrationTask("../../../app"),
      test: {
        command: "vp test --coverage",
        cache: { input: [{ auto: true }, "!coverage/**"] },
      },
      typecheck: typecheckTask,
    },
  },
  test: {
    allowOnly: false,
    include: ["src/**/*.test.ts"],
    coverage: coreCoverage(["src/domain/**/*.ts"]),
  },
});
