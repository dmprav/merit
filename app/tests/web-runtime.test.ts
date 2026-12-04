import { afterEach, expect, it, vi } from "vite-plus/test";

import type * as DbModule from "@merit/db";
import type { Database, DatabaseRunner } from "@merit/db";
import { createOrganizationService } from "@merit/organizations/server";
import { allowDemoEntry } from "@merit/organizations/server/demo";

import { readWebRuntimeConfig } from "../src/server/runtime-config.server";
import { createWebRuntime } from "../src/server/web-runtime.server";

vi.mock("@merit/organizations/server", { spy: true });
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
    name: "uses each production socket peer for demo entry and access requests",
    development: false,
    peers: ["192.0.2.1", "198.51.100.2"],
    demoAddresses: ["192.0.2.1", "198.51.100.2"],
    accessAddresses: ["192.0.2.1", "198.51.100.2"],
    demoStatus: "limited",
  },
  {
    name: "rejects production demo entry when the socket peer is missing",
    development: false,
    peers: [undefined],
    demoAddresses: [],
    accessAddresses: [undefined],
    demoStatus: "unavailable",
  },
  {
    name: "skips the demo entry limiter in development",
    development: true,
    peers: ["192.0.2.1"],
    demoAddresses: [],
    accessAddresses: ["local"],
    demoStatus: "expired",
  },
])("$name", async ({ development, peers, demoAddresses, accessAddresses, demoStatus }) => {
  const origin = "https://merit.example";
  const config = readWebRuntimeConfig(
    { APP_ORIGIN: origin, DATABASE_URL: "postgres://localhost/merit" },
    { development, localWorkspace: false, analytics: {} },
  );
  vi.mocked(allowDemoEntry).mockResolvedValue(false);
  const runtime = createWebRuntime(config, {
    handleStart: async (_request, options) => {
      const result = await options?.context?.demo.start({
        fresh: false,
        resetWorkspaceId: "expired-demo",
      });
      return new Response(result?.state.status);
    },
  });
  try {
    for (const ip of peers) {
      const request = new Request(origin);
      if (ip !== undefined) {
        Object.assign(request, { ip });
      }
      const response = await runtime.fetch(request, {} as never);
      expect(await response.text()).toBe(demoStatus);
    }
    expect(vi.mocked(allowDemoEntry).mock.calls.map(([, address]) => address)).toEqual(
      demoAddresses,
    );
    expect(
      vi.mocked(createOrganizationService).mock.calls.map(([options]) => options.networkAddress),
    ).toEqual(accessAddresses);
  } finally {
    await runtime.close();
  }
});
