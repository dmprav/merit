import { defineConfig } from "vite-plus";

import { coreCoverage } from "./coverage";

export const foundationTestConfig = () =>
  defineConfig({
    run: {
      tasks: {
        test: {
          command: "vp test --coverage",
          cache: { input: [{ auto: true }, "!coverage/**"] },
        },
      },
    },
    test: {
      allowOnly: false,
      include: ["{src,tests}/**/*.test.ts"],
      coverage: coreCoverage(["src/**/*.ts"]),
    },
  });
