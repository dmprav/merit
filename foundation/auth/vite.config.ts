import { defineConfig } from "vite-plus";

import { packageIntegrationTask } from "../../tooling/verification/package-integration-task";

export default defineConfig({
  run: { tasks: { test: "vp test", "test:integration": packageIntegrationTask("../../app") } },
  test: { allowOnly: false, include: ["{src,tests}/**/*.test.ts"] },
});
