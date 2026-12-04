import { afterEach, expect, it, vi } from "vite-plus/test";

import { expireGuestSession } from "@merit/auth/server";
import type { Database } from "@merit/db";
import type { Identity } from "@merit/identity";
import { reportError } from "@merit/telemetry/errors";

import { retireGuestBearer } from "./guest-retirement.server";

vi.mock("@merit/auth/server", () => ({ expireGuestSession: vi.fn() }));
vi.mock("@merit/telemetry/errors", () => ({ reportError: vi.fn() }));

const token = "a".repeat(64);

const database = async <T>(operation: (db: Database) => Promise<T>) => operation({} as Database);

const page = () =>
  new Response("workspace", {
    status: 200,
    headers: { "Content-Type": "text/html", "Set-Cookie": "other=kept" },
  });

const identityFor = (identity: Identity, guest: boolean) => ({
  currentIdentity: async () => identity,
  isGuest: async () => guest,
});

const guestCookie = (response: Response) =>
  response.headers.getSetCookie().find((value) => value.startsWith("merit-demo-session="));

afterEach(() => vi.clearAllMocks());

it.each([true, false])(
  "expires the anonymous bearer and clears its cookie when an account is signed in (secure %s)",
  async (secureCookies) => {
    vi.mocked(expireGuestSession).mockResolvedValue(true);
    const response = await retireGuestBearer(page(), {
      guestToken: token,
      secureCookies,
      identity: identityFor({ status: "authenticated", actor: { userId: "user-a" } }, false),
      database,
    });

    expect(await response.text()).toBe("workspace");
    expect(expireGuestSession).toHaveBeenCalledWith({}, token);
    expect(guestCookie(response)?.split("; ")).toEqual(
      expect.arrayContaining([
        "merit-demo-session=",
        "Path=/",
        "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
        "Max-Age=0",
        "HttpOnly",
        "SameSite=Lax",
      ]),
    );
    expect(guestCookie(response)?.includes("Secure")).toBe(secureCookies);
    expect(response.headers.getSetCookie().some((value) => value.startsWith("other="))).toBe(true);
  },
);

it("clears a presented cookie even when the anonymous session is already gone", async () => {
  vi.mocked(expireGuestSession).mockResolvedValue(false);
  const response = await retireGuestBearer(page(), {
    guestToken: token,
    secureCookies: true,
    identity: identityFor({ status: "authenticated", actor: { userId: "user-a" } }, false),
    database,
  });

  expect(guestCookie(response)).toBeDefined();
});

it.each([
  { identity: { status: "signed_out" } as const, guest: false },
  { identity: { status: "unavailable" } as const, guest: false },
  { identity: { status: "authenticated" as const, actor: { userId: "guest" } }, guest: true },
])("keeps the anonymous session for $identity.status guest=$guest", async ({ identity, guest }) => {
  const response = await retireGuestBearer(page(), {
    guestToken: token,
    secureCookies: true,
    identity: identityFor(identity, guest),
    database,
  });

  expect(expireGuestSession).not.toHaveBeenCalled();
  expect(guestCookie(response)).toBeUndefined();
  expect(response.headers.get("set-cookie")).toBe("other=kept");
});

it("clears the cookie when expiry fails so this browser cannot resume the guest", async () => {
  vi.mocked(expireGuestSession).mockRejectedValue(new Error("database unavailable"));
  const response = await retireGuestBearer(page(), {
    guestToken: token,
    secureCookies: true,
    identity: identityFor({ status: "authenticated", actor: { userId: "user-a" } }, false),
    database,
  });

  expect(await response.text()).toBe("workspace");
  expect(guestCookie(response)).toContain("Max-Age=0");
  expect(reportError).toHaveBeenCalledWith(expect.any(Error), {
    surface: "server",
    operation: "guest.retire",
  });
});

it("does nothing without an anonymous cookie", async () => {
  const response = await retireGuestBearer(page(), {
    guestToken: undefined,
    secureCookies: true,
    identity: identityFor({ status: "authenticated", actor: { userId: "user-a" } }, false),
    database,
  });

  expect(expireGuestSession).not.toHaveBeenCalled();
  expect(response.headers.get("set-cookie")).toBe("other=kept");
});
