import { defineConfig } from "vite-plus";

import { coverageDefaults } from "../../tooling/verification/coverage";

export default defineConfig({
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
    coverage: {
      ...coverageDefaults,
      include: ["src/**/*.ts"],
      exclude: ["**/*.test.ts"],
    },
  },
});
