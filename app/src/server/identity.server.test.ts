import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { createClerkProfileReader } from "@merit/auth/clerk-users";
import { resolveAccountUser, resolveGuestSession } from "@merit/auth/server";
import { currentAccount } from "@merit/auth/session";
import type { Database } from "@merit/db";
import * as telemetry from "@merit/telemetry";
import { setErrorReporter } from "@merit/telemetry/errors";

import { createLocalWebIdentity } from "../development/local-workspace.server";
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
  operatorUserIds: " other, account-a ",
};
const request = { database, guestToken: "guest-token" };
const actor = { userId: "user-a" };

const localRequest = (person: string) =>
  new Request("http://127.0.0.1:3000/app", {
    headers: { cookie: `merit-local-person=${person}` },
  });

beforeEach(() => {
  vi.mocked(currentAccount).mockResolvedValue({
    status: "authenticated",
    clerkUserId: "account-a",
  });
  vi.mocked(resolveAccountUser).mockResolvedValue({ status: "active", userId: actor.userId });
  vi.mocked(resolveGuestSession).mockResolvedValue({ userId: "guest", expiresAt: new Date() });
  vi.mocked(createClerkProfileReader).mockImplementation((_secretKey, id) => async () => ({
    verifiedEmails: [`${id}@example.test`],
    displayName: id,
  }));
});
afterEach(() => {
  setErrorReporter(null);
  vi.resetAllMocks();
});

it("resolves lazily once per request and binds profile and operator access to that actor", async () => {
  const forRequest = createClerkWebIdentity(options);
  const session = forRequest(request);
  expect(createClerkProfileReader).not.toHaveBeenCalled();
  expect(currentAccount).not.toHaveBeenCalled();

  const [identity, emails, name] = await Promise.all([
    session.currentIdentity(),
    session.organizationIdentity.verifiedEmails(actor),
    session.organizationIdentity.displayName(actor),
  ]);

  expect(identity).toEqual({ status: "authenticated", actor });
  expect(emails).toEqual(["account-a@example.test"]);
  expect(name).toBe("account-a");
  expect(await session.organizationIdentity.isOperator(actor)).toBe(true);
  expect(await session.isGuest()).toBe(false);
  expect(currentAccount).toHaveBeenCalledOnce();
  expect(resolveGuestSession).not.toHaveBeenCalled();
  expect(await session.organizationIdentity.verifiedEmails({ userId: "other" })).toEqual([]);
  expect(await session.organizationIdentity.isOperator({ userId: "other" })).toBe(false);

  vi.mocked(currentAccount).mockResolvedValue({
    status: "authenticated",
    clerkUserId: "account-b",
  });
  vi.mocked(resolveAccountUser).mockResolvedValue({ status: "active", userId: "user-b" });
  const next = forRequest(request);
  expect(await next.currentIdentity()).toEqual({
    status: "authenticated",
    actor: { userId: "user-b" },
  });
  expect(await session.currentIdentity()).toEqual(identity);
  expect(await next.organizationIdentity.isOperator({ userId: "user-b" })).toBe(false);
  expect(await next.organizationIdentity.displayName({ userId: "user-b" })).toBe("account-b");
  expect(createClerkProfileReader).toHaveBeenCalledTimes(2);
});

it.each([
  { secretKey: "", publishableKey: "key", browserPublishableKey: "key" },
  { secretKey: "secret", publishableKey: "", browserPublishableKey: "" },
])("does not fall back to a guest for incomplete Clerk configuration: %j", async (clerk) => {
  const session = createClerkWebIdentity({ ...options, clerk })(request);
  expect(await session.currentIdentity()).toEqual({ status: "unavailable" });
  expect(await session.isGuest()).toBe(false);
  expect(currentAccount).not.toHaveBeenCalled();
  expect(resolveGuestSession).not.toHaveBeenCalled();
});

it("reports provider failures and keeps disabled accounts unavailable even with a valid guest cookie", async () => {
  const report = vi.fn();
  setErrorReporter(report);
  vi.mocked(currentAccount).mockRejectedValueOnce(new Error("provider failed"));
  expect(await createClerkWebIdentity(options)(request).currentIdentity()).toEqual({
    status: "unavailable",
  });

  vi.mocked(resolveAccountUser).mockResolvedValueOnce({ status: "disabled" });
  const disabled = createClerkWebIdentity(options)(request);
  expect(await disabled.currentIdentity()).toEqual({ status: "unavailable" });
  expect(await disabled.organizationIdentity.isOperator(actor)).toBe(false);
  expect(await disabled.organizationIdentity.verifiedEmails(actor)).toEqual([]);
  expect(resolveGuestSession).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledExactlyOnceWith({
    surface: "auth",
    operation: "auth.resolve_web_session",
    errorType: "Error",
  });
});

it("reports an account lookup failure once without a guest fallback", async () => {
  const report = vi.fn();
  setErrorReporter(report);
  vi.mocked(resolveAccountUser).mockRejectedValueOnce(new Error("database unavailable"));
  const session = createClerkWebIdentity(options)(request);

  expect(await session.currentIdentity()).toEqual({ status: "unavailable" });
  expect(await session.isGuest()).toBe(false);
  expect(await session.organizationIdentity.isOperator(actor)).toBe(false);
  expect(resolveGuestSession).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledExactlyOnceWith({
    surface: "auth",
    operation: "auth.resolve_web_session",
    errorType: "Error",
  });
});

it("resolves guest sessions when signed out, including when Clerk is unconfigured", async () => {
  vi.mocked(currentAccount).mockResolvedValue({ status: "signed_out" });
  const session = createClerkWebIdentity(options)(request);
  expect(await session.currentIdentity()).toEqual({
    status: "authenticated",
    actor: { userId: "guest" },
  });
  expect(await session.isGuest()).toBe(true);
  expect(await session.organizationIdentity.verifiedEmails({ userId: "guest" })).toEqual([]);
  expect(await session.organizationIdentity.displayName({ userId: "guest" })).toBeNull();
  expect(await session.organizationIdentity.isOperator({ userId: "guest" })).toBe(false);

  const anonymous = createClerkWebIdentity({
    ...options,
    clerk: { secretKey: "", publishableKey: "" },
  })(request);
  expect(await anonymous.isGuest()).toBe(true);
  expect(currentAccount).toHaveBeenCalledOnce();

  vi.mocked(resolveGuestSession).mockResolvedValue(null);
  expect(await createClerkWebIdentity(options)(request).currentIdentity()).toEqual({
    status: "signed_out",
  });
});

it("reports both local identity modes without consulting Clerk", async () => {
  using spans = vi.spyOn(telemetry, "setSpanAttributes");
  const manager = createLocalWebIdentity(localRequest("unknown"), database);
  const managerActor = { userId: "local-workspace-manager" };
  expect(await manager.currentIdentity()).toEqual({
    status: "authenticated",
    actor: managerActor,
  });
  expect(await manager.organizationIdentity.verifiedEmails(managerActor)).toEqual([
    "dana@example.test",
  ]);
  expect(await manager.organizationIdentity.isOperator(managerActor)).toBe(false);
  expect(resolveAccountUser).not.toHaveBeenCalled();

  const operator = createLocalWebIdentity(localRequest("operator"), database);
  expect(await operator.currentIdentity()).toEqual({ status: "authenticated", actor });
  expect(await operator.organizationIdentity.isOperator(actor)).toBe(true);
  expect(await operator.organizationIdentity.displayName(actor)).toBe("Merit operator");
  expect(await operator.organizationIdentity.verifiedEmails(managerActor)).toEqual([]);
  expect(await operator.organizationIdentity.isOperator(managerActor)).toBe(false);
  expect(resolveAccountUser).toHaveBeenCalledExactlyOnceWith(expect.anything(), "local_operator");
  expect(currentAccount).not.toHaveBeenCalled();
  expect(createClerkProfileReader).not.toHaveBeenCalled();
  expect(resolveGuestSession).not.toHaveBeenCalled();
  expect(spans.mock.calls.map(([, attributes]) => attributes["merit.auth.mode"])).toEqual([
    "local",
    "local",
  ]);
});

it.each([
  { person: "reviewer", email: "reviewer@example.test", name: "Robin Ellis" },
  { person: "recipient", email: "recipient@example.test", name: "Invitation recipient" },
])("maps the local $person to its own account and profile", async ({ person, email, name }) => {
  const session = createLocalWebIdentity(localRequest(person), database);

  expect(await session.currentIdentity()).toEqual({ status: "authenticated", actor });
  expect(resolveAccountUser).toHaveBeenCalledExactlyOnceWith(expect.anything(), `local_${person}`);
  expect(await session.organizationIdentity.verifiedEmails(actor)).toEqual([email]);
  expect(await session.organizationIdentity.displayName(actor)).toBe(name);
  expect(await session.organizationIdentity.isOperator(actor)).toBe(false);
});

it("keeps a disabled local provisioning account unavailable", async () => {
  vi.mocked(resolveAccountUser).mockResolvedValueOnce({ status: "disabled" });
  const session = createLocalWebIdentity(localRequest("operator"), database);

  expect(await session.currentIdentity()).toEqual({ status: "unavailable" });
  expect(await session.organizationIdentity.verifiedEmails(actor)).toEqual([]);
  expect(await session.organizationIdentity.displayName(actor)).toBeNull();
  expect(await session.organizationIdentity.isOperator(actor)).toBe(false);
});

it("ignores blank operator entries so an empty account id never gains operator authority", async () => {
  vi.mocked(currentAccount).mockResolvedValue({ status: "authenticated", clerkUserId: "" });
  const session = createClerkWebIdentity({ ...options, operatorUserIds: " , " })(request);

  expect(await session.organizationIdentity.isOperator(actor)).toBe(false);
});
