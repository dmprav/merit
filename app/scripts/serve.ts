import { isIP } from "node:net";
import { fileURLToPath } from "node:url";

import { serve } from "srvx/node";
import { staticMiddleware } from "srvx/static";

import { reportError } from "@merit/telemetry/errors";
import { shutdownServerTelemetry } from "@merit/telemetry/server";

export const startWeb = async (environment: NodeJS.ProcessEnv) => {
  let server: ReturnType<typeof serve> | undefined;
  let closeApplication: (() => Promise<void>) | undefined;

  const drain = async () => {
    try {
      await server?.close();
    } finally {
      try {
        await closeApplication?.();
      } finally {
        await shutdownServerTelemetry();
      }
    }
  };

  let draining: Promise<void> | undefined;

  const stop = () =>
    (draining ??= drain()
      .catch((error: unknown) => {
        reportError(error, { surface: "server", operation: "server.shutdown" });
        process.exitCode = 1;
      })
      .finally(() => {
        process.off("SIGTERM", onSignal);
        process.off("SIGINT", onSignal);
      }));

  const onSignal = () => void stop();

  try {
    const { PORT = "3000", TRUSTED_PROXY_IP } = environment;
    if (TRUSTED_PROXY_IP && !isIP(TRUSTED_PROXY_IP)) {
      throw new Error("TRUSTED_PROXY_IP must be the exact address of the ingress.");
    }

    // Validate the restricted database credential and render the complete public page once,
    // before the process begins accepting traffic. Idle health checks need no database query.
    const { createApplication } = await import("../dist/server/server.js");
    const application = createApplication(environment);
    closeApplication = () => application.close();
    await application.verifyDatabase();
    const page = await application.fetch(new Request(application.origin));
    if (page.status !== 200 || !page.headers.get("content-type")?.includes("text/html")) {
      throw new Error("The public page failed its startup check.");
    }
    await page.arrayBuffer();

    server = serve({
      hostname: "0.0.0.0",
      port: Number(PORT),
      maxRequestBodySize: 26 * 1024 * 1024,
      trustProxy: TRUSTED_PROXY_IP ? [TRUSTED_PROXY_IP] : false,
      middleware: [
        staticMiddleware({ dir: fileURLToPath(new URL("../dist/client/", import.meta.url)) }),
      ],
      gracefulShutdown: false,
      error(error) {
        reportError(error, { surface: "server", operation: "server.transport" });
        return new Response("Internal Server Error", {
          status: 500,
          headers: { "Cache-Control": "no-store" },
        });
      },
      fetch(request) {
        if (new URL(request.url).pathname === "/_ready") {
          return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
        }
        return application.fetch(request);
      },
    });

    await server.ready();

    process.once("SIGTERM", onSignal);
    process.once("SIGINT", onSignal);
  } catch (error) {
    reportError(error, { surface: "server", operation: "server.startup" });
    process.exitCode = 1;
    await stop();
  }
};

if (import.meta.main) {
  await startWeb(process.env);
}
