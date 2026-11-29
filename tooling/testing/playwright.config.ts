import { defineConfig } from "@playwright/test";

import { browserConfig, browserProjects } from "./browser/config";

export default defineConfig(browserConfig, {
  testDir: "browser",
  testMatch: "checks.spec.ts",
  projects: [
    ...browserProjects,
    {
      name: "ui-verify",
      testDir: "../storybook/tests/tooling",
      testMatch: "ui-verify.spec.ts",
      use: { browserName: "chromium" },
    },
  ],
});
