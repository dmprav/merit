import { existsSync } from "node:fs";
import { resolve } from "node:path";

import type { Plugin } from "vite-plus";

import { isLoopbackHostname } from "@merit/http";
import { loadEnvLocalFiles } from "@merit/test-support/env";

export const assertLocalWorkspaceDatabase = (connectionString: string) => {
  const url = new URL(connectionString);
  if (
    url.searchParams.has("host") ||
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !isLoopbackHostname(url.hostname)
  ) {
    throw new Error("Local workspace requires a loopback PostgreSQL database.");
  }
};

const loadLocalEnvironment = (root: string) => {
  const files = [resolve(root, ".env.local")];
  const workspaceRoot = resolve(root, "..");
  if (existsSync(resolve(workspaceRoot, "pnpm-workspace.yaml"))) {
    files.push(resolve(workspaceRoot, ".env.local"));
  }
  loadEnvLocalFiles(files);
};

// Select the fixture adapter only in the dev server; builds always use real authentication.
export const localWorkspace = (): Plugin => {
  let enabled = false;

  return {
    name: "merit-local-workspace",
    config(config, { command, mode, isPreview }) {
      enabled = mode === "local-workspace";
      if (enabled && (command !== "serve" || isPreview)) {
        throw new Error("Local workspace mode is only available in the development server.");
      }
      if (enabled && config.server?.host !== undefined && config.server.host !== "127.0.0.1") {
        throw new Error("Local workspace must listen on 127.0.0.1.");
      }

      return {
        define: { "import.meta.env.MERIT_LOCAL_WORKSPACE": JSON.stringify(enabled) },
        ...(enabled ? { server: { host: "127.0.0.1", allowedHosts: ["localhost"] } } : {}),
      };
    },
    configResolved(config) {
      if (enabled && config.server.host !== "127.0.0.1") {
        throw new Error("Local workspace must listen on 127.0.0.1.");
      }
    },
    configureServer(server) {
      loadLocalEnvironment(server.config.root);
      if (enabled && process.env.DATABASE_URL !== undefined) {
        assertLocalWorkspaceDatabase(process.env.DATABASE_URL);
      }
    },
    configurePreviewServer(server) {
      loadLocalEnvironment(server.config.root);
    },
  };
};
