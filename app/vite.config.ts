import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, lazyPlugins, type ViteDevServer } from "vite-plus";

import { loadEnvLocalFiles, readPort } from "@merit/test-support/env";

import { reactCompilerOptions } from "../tooling/react-compiler";
import { typecheckTask } from "../tooling/verification/typecheck";
import { localWorkspace } from "./local-workspace.config";
import { routes } from "./routes";

loadEnvLocalFiles([
  resolve(import.meta.dirname, ".env.local"),
  resolve(import.meta.dirname, "../.env.local"),
]);

const devPort = readPort(process.env.MERIT_DEV_PORT, 3000);

// Vite handles SIGTERM and the quit shortcut. Route Ctrl+C through the same close hooks.
const closeOnInterrupt = (server: Pick<ViteDevServer, "httpServer" | "close" | "config">) => {
  if (!server.httpServer) {
    return;
  }

  const interrupt = () => {
    process.exitCode = 130;
    void server.close().catch((error: unknown) => server.config.logger.error(String(error)));
  };

  process.once("SIGINT", interrupt);
  server.httpServer.once("close", () => process.off("SIGINT", interrupt));
};

const shutdownTelemetry = async () =>
  (await import("@merit/telemetry/server")).shutdownServerTelemetry();

const isPreviewApplication = (value: unknown): value is { close(): Promise<void> } =>
  typeof value === "object" &&
  value !== null &&
  "close" in value &&
  typeof value.close === "function";

const closePreviewApplication = async () => {
  // Preview and this hook resolve the same built entry in Node's module cache.
  const entry = new URL("./dist/server/server.js", import.meta.url);
  try {
    if (existsSync(entry)) {
      const built: unknown = await import(entry.href);
      if (
        typeof built !== "object" ||
        built === null ||
        !("default" in built) ||
        !isPreviewApplication(built.default)
      ) {
        throw new Error("The preview entry must expose its runtime close function.");
      }
      await built.default.close();
    }
  } finally {
    await shutdownTelemetry();
  }
};

const run = {
  tasks: {
    // The worker runs beside the web server so local development uses the only execution path.
    dev: { command: "vpx scripts/with-worker.ts --watch vp dev", cache: false },
    "dev:workspace": {
      command: "vpx scripts/with-worker.ts --watch vp dev --mode local-workspace",
      cache: false,
    },
    worker: { command: "env MERIT_LOCAL_WORKER=1 vpx src/worker/main.ts", cache: false },
    bundle: "vp build",
    build: { ...typecheckTask, dependsOn: ["bundle"] },
    // Vite Task file tracking aborts pdfinfo under the inspector's 256 MB prlimit
    // ("memory allocation failed", SIGABRT), so these tests run untracked.
    test: { command: "vp test --config vitest.config.ts", cache: false },
    preview: {
      command: `env MERIT_LOCAL_PREVIEW=1 vpx scripts/with-worker.ts vp preview --host localhost --port ${devPort} --strictPort`,
      cache: false,
    },
    "demo:cleanup": { command: "vpx scripts/clean-demos.ts", cache: false },
    "db:seed": { command: "vpx scripts/seed.ts", cache: false },
    smoke: { command: "vpx tests/smoke.ts", cache: false },
    "test:integration": {
      command: "vp test --config vitest.integration.config.ts",
      cache: false,
    },
    "test:demo-browser": {
      command: "vpx tests/demo-browser.ts --project desktop",
      cache: false,
    },
    "test:demo-browser:all": { command: "vpx tests/demo-browser.ts", cache: false },
    "test:workspace": {
      command: "vpx tests/workspace-browser.ts --project desktop",
      cache: false,
    },
    "test:workspace:all": { command: "vpx tests/workspace-browser.ts", cache: false },
  },
};

// Pre-bundle lazily reached client libraries on dev startup so browser journeys never
// trigger mid-test reloads or stale module imports.
const clientDependencies = [
  "@merit/ui > @merit/dates > @internationalized/date",
  "@tanstack/react-devtools",
  "@merit/forms > @tanstack/react-form",
  "@tanstack/react-query",
  "@tanstack/react-query-devtools",
  "@tanstack/react-router",
  "@tanstack/react-router-devtools",
  "@tanstack/react-router-ssr-query",
  "@merit/product > @merit/tables > @tanstack/react-table",
  "@merit/drafts > dexie",
  "i18next",
  "react-i18next",
  "@merit/ui > react-aria-components/Button",
  "@merit/ui > react-aria-components/Calendar",
  "@merit/ui > react-aria-components/Dialog",
  "@merit/ui > react-aria-components/Heading",
  "@merit/ui > react-aria-components/I18nProvider",
  "@merit/ui > react-aria-components/ListBox",
  "@merit/ui > react-aria-components/Menu",
  "@merit/ui > react-aria-components/Modal",
  "@merit/ui > react-aria-components/Popover",
  "@merit/ui > react-aria-components/Select",
  "@merit/ui > react-aria-components/Tabs",
  "@merit/ui > react-aria-components/TextField",
  "@merit/ui > react-aria-components/Tooltip",
  "@merit/ui > react-aria-components/composeRenderProps",
  "zod",
];

export default defineConfig({
  publicDir: "./public",
  build: { sourcemap: process.env.MERIT_COVERAGE === "1" },
  // Task discovery must not run plugin hooks that clear the production output.
  plugins: lazyPlugins(() => [
    localWorkspace(),
    {
      name: "merit-server-shutdown",
      configureServer: closeOnInterrupt,
      configurePreviewServer: closeOnInterrupt,
      closeServer: shutdownTelemetry,
      closePreviewServer: closePreviewApplication,
    },
    tanstackStart({
      srcDirectory: "./src",
      server: { entry: "./server.ts" },
      router: {
        // The virtual tree scans only the explicitly mounted app route directories.
        routesDirectory: "../..",
        virtualRouteConfig: routes,
        codeSplittingOptions: {
          defaultBehavior: [["component"]],
          splitBehavior: ({ routeId }) => {
            // Resource recovery must render even when an unvisited screen cannot download.
            if (
              routeId.startsWith("/_product/app/$workspaceSlug/") ||
              routeId.startsWith("/_administration/")
            ) {
              return [["component", "loader"]];
            }
            if (routeId.startsWith("/_product") || routeId === "/_administration") {
              return [["component", "pendingComponent", "errorComponent", "loader"]];
            }
            return undefined;
          },
        },
      },
      importProtection: {
        behavior: "error",
        client: {
          specifiers: [
            /^@tanstack\/(react|solid|vue)-start\/server$/,
            /^@merit\/(db|mcp|test-support)(\/|$)/,
            /^@merit\/telemetry($|\/(?!errors$))/,
            /^@opentelemetry\//,
            /^@merit\/auth\/(clerk-oauth|clerk-users|schema|session)(\/|$)/,
            /^@merit\/[^/]+\/(server|testing|schema|scope|locks)(\/|$)/,
          ],
          files: [
            "**/*.server.*",
            /\/capabilities\/[^/]+\/(?:business\/)?src\/server\//,
            /\/interfaces\/mcp\/src\//,
          ],
        },
      },
    }),
    react({ compiler: reactCompilerOptions }),
  ]),
  ssr: { noExternal: ["zod"] },
  server: { port: devPort, strictPort: true },
  environments: {
    client: { optimizeDeps: { include: clientDependencies } },
  },
  run,
});
