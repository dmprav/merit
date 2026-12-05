import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { resolveAccountUser, resolveGuestSession } from "@merit/auth/server";
import { currentAccount } from "@merit/auth/session";
import type { Database } from "@merit/db";
import { setErrorReporter } from "@merit/telemetry/errors";

import { createClerkWebIdentity } from "./identity.server";

vi.mock("@merit/auth/server", () => ({
  resolveAccountUser: vi.fn(),
  resolveGuestSession: vi.fn(),
}));
vi.mock("@merit/auth/session", () => ({ currentAccount: vi.fn() }));
vi.mock("@merit/auth/clerk-users", () => ({ createClerkProfileReader: vi.fn() }));

const database = async <T>(operation: (db: Database) => Promise<T>) => operation({} as Database);

const options = {
  clerk: { secretKey: "secret", publishableKey: "key", browserPublishableKey: "key" },
  operatorUserIds: "",
};
const request = { database, guestToken: "guest-token" };

beforeEach(() => {
  vi.mocked(currentAccount).mockResolvedValue({
    status: "authenticated",
    clerkUserId: "account-a",
  });
  vi.mocked(resolveGuestSession).mockResolvedValue(null);
});
afterEach(() => {
  setErrorReporter(null);
  vi.resetAllMocks();
});

it("reports an account lookup failure that makes Merit unavailable", async () => {
  const report = vi.fn();
  setErrorReporter(report);
  vi.mocked(resolveAccountUser).mockRejectedValueOnce(new Error("database unavailable"));

  const session = createClerkWebIdentity(options)(request);

  expect(await session.currentIdentity()).toEqual({ status: "unavailable" });
  expect(report).toHaveBeenCalledWith(
    expect.objectContaining({ surface: "auth", errorType: "Error" }),
  );
});

it("reports a Clerk session failure that makes Merit unavailable", async () => {
  const report = vi.fn();
  setErrorReporter(report);
  vi.mocked(currentAccount).mockRejectedValueOnce(new Error("Clerk unavailable"));

  const session = createClerkWebIdentity(options)(request);

  expect(await session.currentIdentity()).toEqual({ status: "unavailable" });
  expect(report).toHaveBeenCalledWith(
    expect.objectContaining({ surface: "auth", errorType: "Error" }),
  );
});
