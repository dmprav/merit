import { afterEach, expect, it, vi } from "vite-plus/test";

import type * as AuthServer from "@merit/auth/server";
import type * as AuthSession from "@merit/auth/session";
import type * as DatabaseModule from "@merit/db";

const auth = vi.hoisted(() => ({
  currentAccount: vi.fn(),
  expireGuestSession: vi.fn(),
  resolveAccountUser: vi.fn(),
  resolveGuestSession: vi.fn(),
}));
const render = vi.hoisted(() => vi.fn(async () => new Response("workspace")));

vi.mock("@merit/auth/session", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthSession>()),
  currentAccount: auth.currentAccount,
}));
vi.mock("@merit/auth/server", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthServer>()),
  expireGuestSession: auth.expireGuestSession,
  resolveAccountUser: auth.resolveAccountUser,
  resolveGuestSession: auth.resolveGuestSession,
}));
vi.mock("@merit/db", async (importOriginal) => {
  const actual = await importOriginal<typeof DatabaseModule>();

  const run = async <T>(operation: (db: never) => Promise<T>) => operation({} as never);

  return {
    ...actual,
    createDatabasePool: () => ({ run, close: vi.fn() }),
    createRequestDatabase: () => ({ run, close: async () => {} }),
  };
});
vi.mock("@tanstack/react-start/server-entry", () => ({
  default: { fetch: render },
  createServerEntry: <T>(entry: T) => entry,
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

const token = "b".repeat(64);

const serve = async () => {
  vi.stubEnv("APP_ORIGIN", "https://merit.example");
  vi.stubEnv("CLERK_SECRET_KEY", "secret");
  vi.stubEnv("CLERK_PUBLISHABLE_KEY", "key");
  vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "key");
  vi.resetModules();
  auth.currentAccount.mockResolvedValue({ status: "authenticated", clerkUserId: "account-a" });
  auth.resolveAccountUser.mockResolvedValue({ status: "active", userId: "user-a" });
  auth.expireGuestSession.mockResolvedValue(true);
  auth.resolveGuestSession.mockResolvedValue({ userId: "guest", expiresAt: new Date() });
  const { default: entry } = await import("../../server");
  return (cookie?: string) =>
    entry.fetch(
      new Request("https://merit.example/app", {
        headers: cookie ? { cookie } : {},
      }),
      {} as never,
    );
};

it("retires a lingering anonymous session on a signed-in request", async () => {
  const fetch = await serve();
  const response = await fetch(`merit-demo-session=${token}`);

  expect(await response.text()).toBe("workspace");
  expect(auth.expireGuestSession).toHaveBeenCalledWith({}, token);
  expect(auth.resolveGuestSession).not.toHaveBeenCalled();
  expect(response.headers.get("set-cookie")).toContain("merit-demo-session=;");
  expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
});

it("keeps an anonymous session while the account is signed out", async () => {
  const fetch = await serve();
  auth.currentAccount.mockResolvedValue({ status: "signed_out" });
  const response = await fetch(`merit-demo-session=${token}`);

  expect(auth.expireGuestSession).not.toHaveBeenCalled();
  expect(auth.resolveGuestSession).toHaveBeenCalledWith({}, token);
  expect(response.headers.get("set-cookie")).toBeNull();
});
