import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

import { reactCompilerOptions } from "../../tooling/react-compiler";
import { componentTestTimeout } from "../../tooling/testing/component-tests";

export default defineConfig({
  run: { tasks: { test: "vp test" } },
  plugins: [react({ compiler: reactCompilerOptions })],
  test: {
    allowOnly: false,
    environment: "jsdom",
    testTimeout: componentTestTimeout,
    include: ["{src,tests}/**/*.test.{ts,tsx}"],
    setupFiles: ["./tests/setup.ts"],
  },
});
