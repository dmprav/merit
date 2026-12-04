import { defineConfig } from "vite-plus";

import { coreCoverage } from "./coverage";
import { packageIntegrationTask } from "./package-integration-task";

export const businessTestConfig = (include: string[] = [], exclude: string[] = []) =>
  defineConfig({
    run: {
      tasks: {
        "test:integration": packageIntegrationTask("../../../app"),
        test: {
          command: "vp test --coverage",
          cache: { input: [{ auto: true }, "!coverage/**"] },
        },
      },
    },
    test: {
      allowOnly: false,
      include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
      coverage: coreCoverage(
        ["src/domain/**/*.ts", "src/api/**/*.ts", ...include],
        ["**/*.test.ts", ...exclude],
      ),
    },
  });
