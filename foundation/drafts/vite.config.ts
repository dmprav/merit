import { defineConfig } from "vite-plus";

import { componentTestTimeout } from "../../tooling/testing/component-tests";
import { typecheckTask } from "../../tooling/verification/typecheck";

const policyTests = [
  "src/store.test.ts",
  "src/sessions.test.ts",
  "src/indexed-db/format.test.ts",
  "src/same-draft-value.test.ts",
];

export default defineConfig({
  run: { tasks: { test: "vp test", typecheck: typecheckTask } },
  test: {
    allowOnly: false,
    projects: [
      {
        extends: true,
        test: { name: "policy", environment: "node", include: policyTests },
      },
      {
        extends: true,
        test: {
          name: "browser",
          environment: "jsdom",
          testTimeout: componentTestTimeout,
          include: ["{src,tests}/**/*.test.{ts,tsx}"],
          exclude: policyTests,
          setupFiles: ["./tests/setup.ts"],
        },
      },
    ],
  },
});
