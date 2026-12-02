import { fileURLToPath } from "node:url";

import { defineConfig } from "@playwright/test";

import { browserConfig } from "@merit/test-support/browser/config";

import { appOrigin, appPort } from "./ports.ts";

const prebuilt = process.env.MERIT_DEMO_PREBUILT === "1";

export default defineConfig(browserConfig, {
  testMatch: "**/*.demo.spec.ts",
  testIgnore: prebuilt ? "**/devtools.demo.spec.ts" : [],
  use: { baseURL: appOrigin },
  webServer: {
    command: `../node_modules/.bin/vp ${prebuilt ? "preview" : "dev"} --host localhost --port ${appPort} --strictPort`,
    cwd: fileURLToPath(new URL("../..", import.meta.url)),
    url: appOrigin,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...(prebuilt && { MERIT_LOCAL_PREVIEW: "1", APP_ORIGIN: appOrigin }),
      VITE_CLERK_PUBLISHABLE_KEY: "",
      CLERK_SECRET_KEY: "",
      CLERK_PUBLISHABLE_KEY: "",
    },
  },
});
