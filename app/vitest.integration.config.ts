import { defineConfig } from "vite-plus";

import { integrationTestFiles } from "../tooling/verification/app-test-files";

export default defineConfig({
  test: {
    allowOnly: false,
    include: integrationTestFiles,
    testTimeout: 10000,
    hookTimeout: 15000,
  },
});
