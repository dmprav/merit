import { afterEach, expect, it, vi } from "vite-plus/test";

import type * as DbModule from "@merit/db";
import type { Database, DatabaseRunner } from "@merit/db";
import { allowDemoEntry } from "@merit/organizations/server/demo";

import { readWebRuntimeConfig } from "../src/server/runtime-config.server";
import { createWebRuntime } from "../src/server/web-runtime.server";

vi.mock("@merit/organizations/server/demo", { spy: true });
vi.mock("@merit/db", async (original) => ({
  ...(await original<typeof DbModule>()),
  createDatabasePool: () => ({
    run: (async (operation) => operation({} as Database)) satisfies DatabaseRunner,
    close: vi.fn(),
  }),
}));

afterEach(() => {
  vi.resetAllMocks();
});

it.each([
  {
    name: "uses each production socket peer for demo entry and validates access requests",
    development: false,
    peers: ["192.0.2.1", "198.51.100.2"],
    demoAddresses: ["192.0.2.1", "198.51.100.2"],
    accessStatus: "invalid_input",
    demoStatus: "limited",
  },
  {
    name: "rejects production demo entry and access requests when the socket peer is missing",
    development: false,
    peers: [undefined],
    demoAddresses: [],
    accessStatus: "unavailable",
    demoStatus: "unavailable",
  },
  {
    name: "skips the demo entry limiter in development",
    development: true,
    peers: ["192.0.2.1"],
    demoAddresses: [],
    accessStatus: "invalid_input",
    demoStatus: "expired",
  },
])("$name", async ({ development, peers, demoAddresses, accessStatus, demoStatus }) => {
  const origin = "https://merit.example";
  const config = readWebRuntimeConfig(
    { APP_ORIGIN: origin, DATABASE_URL: "postgres://localhost/merit" },
    { development, localWorkspace: false, analytics: {} },
  );
  vi.mocked(allowDemoEntry).mockResolvedValue(false);
  const runtime = createWebRuntime(config, {
    handleStart: async (_request, options) => {
      const demo = await options?.context?.demo.start({
        fresh: false,
        resetWorkspaceId: "expired-demo",
      });
      // An invalid email reaches validation only when the runtime provided an address.
      const access = await options?.context?.accessRequests.requestAccess({ email: "invalid" });
      return Response.json({ demoStatus: demo?.state.status, accessStatus: access?.status });
    },
  });
  try {
    for (const ip of peers) {
      const request = new Request(origin);
      if (ip !== undefined) {
        Object.assign(request, { ip });
      }
      const response = await runtime.fetch(request, {} as never);
      expect(await response.json()).toEqual({ demoStatus, accessStatus });
    }
    expect(vi.mocked(allowDemoEntry).mock.calls.map(([, address]) => address)).toEqual(
      demoAddresses,
    );
  } finally {
    await runtime.close();
  }
});
