import { afterEach, expect, it, vi } from "vite-plus/test";

import type { Database } from "@merit/db";
import type { Identity } from "@merit/identity";
import { setErrorReporter } from "@merit/telemetry/errors";

import { demoDestination } from "./demo-workspace.server";
import { createDemoServices } from "./demo.server";

const { allowDemoEntry, readDemoWorkspace } = vi.hoisted(() => ({
  allowDemoEntry: vi.fn(),
  readDemoWorkspace: vi.fn(),
}));

vi.mock("@merit/organizations/server/demo", () => ({ allowDemoEntry, readDemoWorkspace }));
vi.mock(import("./demo-workspace.server"), async (importOriginal) => ({
  ...(await importOriginal()),
  demoDestination: vi.fn(),
}));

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
    { enabled: true },
  );

  await expect(demo.read()).resolves.toEqual({ status: "unavailable" });
  expect(report).toHaveBeenCalledExactlyOnceWith({
    surface: "demo",
    operation: "demo.read",
    errorType: "Error",
  });
});

it("continues to the session check when demo rate limiting is disabled", async () => {
  const identity = vi.fn<() => Promise<Identity>>(async () => ({ status: "signed_out" }));
  const demo = createDemoServices(database, identity, "expired-token", async () => false, {
    enabled: false,
  });

  await expect(demo.start({ fresh: false })).resolves.toEqual({ state: { status: "expired" } });
  expect(identity).toHaveBeenCalledOnce();
  expect(allowDemoEntry).not.toHaveBeenCalled();
});

it("denies demo entry before checking the session when rate limiting has no address", async () => {
  const identity = vi.fn<() => Promise<Identity>>(async () => ({ status: "signed_out" }));
  const demo = createDemoServices(database, identity, undefined, async () => false, {
    enabled: true,
  });

  await expect(demo.start({ fresh: false })).resolves.toEqual({ state: { status: "unavailable" } });
  expect(identity).not.toHaveBeenCalled();
  expect(allowDemoEntry).not.toHaveBeenCalled();
});

it("checks the supplied address before checking the session and denies exhausted allowance", async () => {
  allowDemoEntry.mockResolvedValueOnce(false);
  const identity = vi.fn<() => Promise<Identity>>(async () => ({ status: "signed_out" }));
  const demo = createDemoServices(database, identity, undefined, async () => false, {
    enabled: true,
    networkAddress: "192.0.2.1",
  });

  await expect(demo.start({ fresh: false })).resolves.toEqual({ state: { status: "limited" } });
  expect(allowDemoEntry).toHaveBeenCalledExactlyOnceWith(expect.anything(), "192.0.2.1");
  expect(identity).not.toHaveBeenCalled();
});
