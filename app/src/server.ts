import { env } from "node:process";

import handler, { createServerEntry } from "@tanstack/react-start/server-entry";

import { readAnalyticsConfig } from "./analytics-config";
import { readWebRuntimeConfig } from "./server/runtime-config.server";
import { createWebRuntime } from "./server/web-runtime.server";

export const createApplication = (environment: NodeJS.ProcessEnv) => {
  const development = import.meta.env.DEV;
  const localWorkspace = Boolean(import.meta.env.MERIT_LOCAL_WORKSPACE);
  const clerkPublishableKey: unknown = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
  const config = readWebRuntimeConfig(environment, {
    development,
    localWorkspace,
    clerkPublishableKey: typeof clerkPublishableKey === "string" ? clerkPublishableKey : undefined,
    analytics: readAnalyticsConfig(),
  });
  const runtime = createWebRuntime(config, {
    handleStart: handler.fetch,
    // Keep this compile-time branch so production builds exclude fixture identities.
    createLocalIdentity: import.meta.env.MERIT_LOCAL_WORKSPACE
      ? async (request, database) => {
          const local = await import("./development/local-workspace.server");
          if (!local.allowsLocalWorkspaceRequest(request)) {
            return new Response("Local workspace requires a same-origin loopback request.", {
              status: 403,
            });
          }
          return local.createLocalWebIdentity(request, database);
        }
      : undefined,
  });
  return { ...runtime, ...createServerEntry({ fetch: runtime.fetch }) };
};

// Vite dev and preview ask the default entry to handle requests directly.
const createViteEntry = () => {
  let application: ReturnType<typeof createApplication> | undefined;
  return {
    fetch: (...args: Parameters<typeof handler.fetch>) =>
      (application ??= createApplication(env)).fetch(...args),
    async close() {
      const current = application;
      application = undefined;
      await current?.close();
    },
  };
};

export default createViteEntry();
