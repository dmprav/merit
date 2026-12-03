import { afterEach, expect, it, vi } from "vite-plus/test";

import type { Database } from "@merit/db";
import { setErrorReporter } from "@merit/telemetry/errors";

import { demoDestination } from "./demo-workspace.server";
import { createDemoServices } from "./demo.server";

const { readDemoWorkspace } = vi.hoisted(() => ({ readDemoWorkspace: vi.fn() }));

vi.mock("@merit/organizations/server/demo", () => ({ readDemoWorkspace }));
vi.mock("./demo-workspace.server", () => ({ demoDestination: vi.fn() }));

const database = async <T>(operation: (db: Database) => Promise<T>) => operation({} as Database);

afterEach(() => {
  setErrorReporter(null);
  vi.resetAllMocks();
});

it("returns unavailable and reports once when it cannot read the demo destination", async () => {
  const report = vi.fn();
  setErrorReporter(report);
  readDemoWorkspace.mockResolvedValueOnce({
    status: "ready",
    workspace: {
      id: "demo-a",
      slug: "demo-a",
      name: "Demo A",
      kind: "demo",
      demoExpiresAt: new Date("2030-01-01"),
      demoSeedVersion: 1,
    },
  });
  vi.mocked(demoDestination).mockRejectedValueOnce(new Error("private destination error"));
  const demo = createDemoServices(
    database,
    async () => ({ status: "authenticated", actor: { userId: "user-a" } }),
    undefined,
    async () => false,
    undefined,
  );

  await expect(demo.read()).resolves.toEqual({ status: "unavailable" });
  expect(report).toHaveBeenCalledExactlyOnceWith({
    surface: "demo",
    operation: "demo.read",
    errorType: "Error",
  });
});
