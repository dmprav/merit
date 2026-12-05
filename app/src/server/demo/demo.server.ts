import { createGuestSession, renewGuestSession } from "@merit/auth/server";
import type { DatabaseRunner } from "@merit/db";
import { readCookie } from "@merit/http";
import type { Actor, Identity } from "@merit/identity";
import { readDemoWorkspace } from "@merit/organizations/server/demo";
import type { DemoServices } from "@merit/product/context";
import { reportError } from "@merit/telemetry/errors";

import { checkDemoEntry, demoDestination, seedDemoWorkspace } from "./demo-workspace.server";

const guestCookieName = "merit-demo-session";
// Anonymous visitors work under this fictional name, apart from the authors of prepared history.
const demoVisitorName = "Demo visitor";

export const demoCookie = (request: Request) =>
  readCookie(request.headers.get("cookie"), guestCookieName);

/** Replace the anonymous session cookie. Attributes match the cookie that startDemo sets. */
export const expiredGuestCookie = (secure: boolean) =>
  [
    `${guestCookieName}=`,
    "Path=/",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    "Max-Age=0",
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");

type DemoRateLimit =
  | { enabled: false; networkAddress?: never }
  | { enabled: true; networkAddress?: string };

export const createDemoServices = (
  database: DatabaseRunner,
  identity: () => Promise<Identity>,
  guestToken: string | undefined,
  isGuest: () => Promise<boolean>,
  rateLimit: DemoRateLimit,
): DemoServices => {
  return {
    read: async () => {
      try {
        const current = await identity();
        if (current.status === "unavailable") {
          return { status: "unavailable" };
        }
        if (current.status !== "authenticated") {
          return { status: guestToken ? "expired" : "empty" };
        }

        const result = await database((db) => readDemoWorkspace(db, current.actor));
        return result.status === "ready"
          ? await demoDestination(database, result.workspace, current.actor)
          : result;
      } catch (error) {
        reportError(error, { surface: "demo", operation: "demo.read" });
        return { status: "unavailable" };
      }
    },
    start: async (input) => {
      try {
        const problem = rateLimit.enabled
          ? await checkDemoEntry(database, rateLimit.networkAddress)
          : null;
        if (problem) {
          return { state: problem };
        }

        const current = await identity();
        if (current.status === "unavailable") {
          return { state: { status: "unavailable" } };
        }
        if (
          current.status === "signed_out" &&
          ((guestToken && !input.fresh) || input.resetWorkspaceId)
        ) {
          return { state: { status: "expired" } };
        }

        const provisioned = await provisionDemo(database, current, input);
        const { actor, result } = provisioned;
        let { cookie } = provisioned;
        if (result.status !== "ready") {
          return { state: result, cookie };
        }

        if (!cookie && guestToken && (await isGuest())) {
          const session = await database((db) => renewGuestSession(db, guestToken));
          if (session) {
            cookie = { token: guestToken, expiresAt: session.expiresAt };
          }
        }

        return { state: await demoDestination(database, result.workspace, actor), cookie };
      } catch (error) {
        reportError(error, { surface: "demo", operation: "demo.start" });
        return { state: { status: "unavailable" } };
      }
    },
  };
};

const provisionDemo = (
  database: DatabaseRunner,
  current: Identity,
  input: Parameters<DemoServices["start"]>[0],
) =>
  database((db) =>
    db.transaction(async (tx) => {
      let cookie: { token: string; expiresAt: Date } | undefined;
      let actor: Actor;
      if (current.status === "authenticated") {
        actor = current.actor;
      } else {
        const session = await createGuestSession(tx, demoVisitorName);
        cookie = session;
        actor = { userId: session.userId };
      }
      const result = await seedDemoWorkspace(tx, actor, input);

      return { actor, result, cookie };
    }),
  );
