import { spawnSync } from "node:child_process";

import { serve as listen } from "srvx/node";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

const database = "postgres://db.example/merit";

const checkTransportFailure = async (options: Parameters<typeof listen>[0]) => {
  using diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  const server = listen({ ...options, hostname: "127.0.0.1", port: 0 });
  onTestFinished(() => server.close(true));
  await server.ready();
  const response = await fetch(new URL("/test-request", server.url));
  expect(response.status).toBe(500);
  expect(await response.text()).toBe("Internal Server Error");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(diagnostic.mock.calls).toEqual([
    ["[merit:error]", '{"surface":"server","operation":"server.transport","errorType":"Error"}'],
  ]);
};

it("starts the Node listener with the release request body ceiling", async () => {
  let finishDrain = () => {};

  const stopListener = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finishDrain = resolve;
      }),
  );
  const closeApplication = vi.fn(async () => {});
  const shutdownTelemetry = vi.fn(async () => {});
  const serve = vi.fn((_options: Parameters<typeof listen>[0]) => ({
    close: stopListener,
    ready: async () => {},
  }));
  const verifyDatabase = vi.fn(async () => {});
  vi.doMock("srvx/node", () => ({ serve }));
  vi.doMock("@merit/telemetry/server", () => ({ shutdownServerTelemetry: shutdownTelemetry }));
  vi.doMock("../dist/server/server.js", () => ({
    createApplication: () => ({
      origin: "https://merit.example",
      verifyDatabase,
      close: closeApplication,
      fetch: (request: Request) => {
        if (new URL(request.url).pathname === "/test-request") {
          throw new Error("private-request-details");
        }
        return new Response("", { headers: { "Content-Type": "text/html" } });
      },
    }),
  }));
  const signals = vi.spyOn(process, "once");
  vi.stubEnv("DATABASE_URL", database);
  vi.stubEnv("APP_ORIGIN", "https://merit.example");
  try {
    const { startWeb } = await import("../scripts/serve");
    await startWeb({});
    expect(verifyDatabase).toHaveBeenCalledOnce();
    expect(serve).toHaveBeenCalledWith(
      expect.objectContaining({ maxRequestBodySize: 26 * 1024 * 1024 }),
    );
    await checkTransportFailure(serve.mock.calls[0]![0]);
    const registered = signals.mock.calls.filter(
      ([name]) => name === "SIGINT" || name === "SIGTERM",
    );
    expect(registered).toHaveLength(2);
    for (const [name, stop] of registered) {
      process.off(name, stop);
      stop();
    }
    expect(stopListener).toHaveBeenCalledOnce();
    expect(closeApplication).not.toHaveBeenCalled();
    finishDrain();
    await vi.waitFor(() => expect(shutdownTelemetry).toHaveBeenCalledOnce());
    expect(closeApplication).toHaveBeenCalledOnce();
    expect(closeApplication).toHaveBeenCalledBefore(shutdownTelemetry);
  } finally {
    signals.mockRestore();
    vi.unstubAllEnvs();
    vi.doUnmock("srvx/node");
    vi.doUnmock("@merit/telemetry/server");
    vi.doUnmock("../dist/server/server.js");
  }
});

it("imports the production server entry without runtime configuration", () => {
  const run = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", "await import('./dist/server/server.js')"],
    {
      cwd: new URL("..", import.meta.url),
      env: { ...process.env, MERIT_LOCAL_PREVIEW: "", APP_ORIGIN: "", DATABASE_URL: "" },
      encoding: "utf8",
    },
  );

  expect(run.status, run.stderr).toBe(0);
});

it.each([
  { DATABASE_URL: undefined, APP_ORIGIN: "https://merit.example", missing: "DATABASE_URL" },
  { DATABASE_URL: database, APP_ORIGIN: undefined, missing: "APP_ORIGIN" },
  { DATABASE_URL: "", APP_ORIGIN: "https://merit.example", missing: "DATABASE_URL" },
  { DATABASE_URL: database, APP_ORIGIN: "", missing: "APP_ORIGIN" },
  { DATABASE_URL: database, APP_ORIGIN: "http://localhost:3000", missing: "APP_ORIGIN" },
  { DATABASE_URL: database, APP_ORIGIN: "https://example.com/path", missing: "APP_ORIGIN" },
])(
  "rejects invalid deployed configuration before serving ($missing, $APP_ORIGIN)",
  ({ missing, ...settings }) => {
    const run = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        "const { createApplication } = await import('./dist/server/server.js'); createApplication(process.env);",
      ],
      {
        cwd: new URL("..", import.meta.url),
        env: { ...process.env, MERIT_LOCAL_PREVIEW: "", ...settings },
        encoding: "utf8",
      },
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(missing);
  },
);

it.each([
  { APP_ORIGIN: "https://merit.example/private-startup-marker", DATABASE_URL: database },
  {
    APP_ORIGIN: "https://merit.example",
    DATABASE_URL: "postgres://private-startup-marker@127.0.0.1:1/merit",
  },
])("reports standalone startup failures once and exits", (settings) => {
  const run = spawnSync(process.execPath, ["--import", "tsx", "scripts/serve.ts"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, MERIT_LOCAL_PREVIEW: "", ...settings },
    encoding: "utf8",
    timeout: 15_000,
  });
  expect(run.status).toBe(1);
  expect(run.stderr.trim()).toBe(
    '[merit:error] {"surface":"server","operation":"server.startup","errorType":"Error"}',
  );
  expect(run.stdout).not.toContain("private-startup-marker");
});
