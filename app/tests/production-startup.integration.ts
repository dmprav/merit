import { spawnSync } from "node:child_process";

import { expect, it, vi } from "vite-plus/test";

const database = "postgres://db.example/merit";

it("starts the Node listener with the release request body ceiling", async () => {
  const listening = new Error("listener configured");
  const serve = vi.fn(() => {
    throw listening;
  });
  vi.doMock("srvx/node", () => ({ serve }));
  vi.doMock("@merit/db", () => ({ createDatabasePool: () => async () => {} }));
  vi.doMock("../dist/server/server.js", () => ({
    default: { fetch: () => new Response("", { headers: { "Content-Type": "text/html" } }) },
  }));
  vi.stubEnv("DATABASE_URL", database);
  vi.stubEnv("APP_ORIGIN", "https://merit.example");
  try {
    await expect(import("../scripts/serve")).rejects.toBe(listening);
    expect(serve).toHaveBeenCalledWith(
      expect.objectContaining({ maxRequestBodySize: 26 * 1024 * 1024 }),
    );
  } finally {
    vi.unstubAllEnvs();
    vi.doUnmock("srvx/node");
    vi.doUnmock("@merit/db");
    vi.doUnmock("../dist/server/server.js");
  }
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
      ["--input-type=module", "-e", "await import('./dist/server/server.js')"],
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
