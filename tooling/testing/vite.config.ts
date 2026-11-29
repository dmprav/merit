import { defineConfig } from "vite-plus";
import { configDefaults } from "vite-plus/test/config";

import { packageIntegrationTask } from "../verification/package-integration-task";
import { componentTestTimeout } from "./component-tests";

export default defineConfig({
  run: {
    tasks: {
      "test:integration": packageIntegrationTask("../../app"),
      test: "vp test",
      "test:browser": {
        command:
          "playwright test --config playwright.config.ts --project=desktop --project=ui-verify",
        cache: false,
      },
      "test:browser:all": {
        command: "playwright test --config playwright.config.ts",
        cache: false,
      },
    },
  },
  test: {
    allowOnly: false,
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          include: ["**/*.test.{ts,tsx}"],
          exclude: [...configDefaults.exclude, "ui/**"],
        },
      },
      {
        extends: true,
        test: {
          name: "ui",
          environment: "jsdom",
          testTimeout: componentTestTimeout,
          environmentOptions: { jsdom: { url: "http://localhost:3000/" } },
          include: ["ui/**/*.test.{ts,tsx}"],
          setupFiles: ["./ui/setup-workspace.ts"],
        },
      },
    ],
  },
});
