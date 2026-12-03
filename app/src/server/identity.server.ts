import type { Actor, Identity } from "@merit/auth";
import { createClerkProfileReader } from "@merit/auth/clerk-users";
import { resolveAccountUser, resolveGuestSession } from "@merit/auth/server";
import { currentAccount } from "@merit/auth/session";
import type { DatabaseRunner } from "@merit/db";
import { setSpanAttributes, withSpan } from "@merit/telemetry";

export type OrganizationIdentity = {
  isOperator: (actor: Actor) => Promise<boolean>;
  verifiedEmails: (actor: Actor) => Promise<string[]>;
  displayName: (actor: Actor) => Promise<string | null>;
};

export const createClerkIdentitySupport = (secretKey: string, operatorUserIds: string) => {
  const operators = new Set(
    operatorUserIds
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
  const readProfile = createClerkProfileReader(secretKey);

  return {
    isOperatorAccount: (clerkUserId: string) => operators.has(clerkUserId),
    readProfile,
  };
};

type ClerkWebIdentityOptions = {
  database: DatabaseRunner;
  guestToken?: string;
  clerk: { secretKey: string; publishableKey: string; browserPublishableKey?: string };
  operatorUserIds: string;
};

type Profile = { verifiedEmails: string[]; displayName: string | null };

type AccountSession = {
  source: "clerk" | "local";
  operator: boolean;
  readProfile: () => Promise<Profile>;
};

type AuthenticatedSession = Extract<Identity, { status: "authenticated" }> &
  (AccountSession | { source: "guest"; operator?: never; readProfile?: never });

type ResolvedWebSession = AuthenticatedSession | Exclude<Identity, { status: "authenticated" }>;

type ResolveWebSession = () => Promise<ResolvedWebSession>;

const resolveClerkAccount = async (clerk: ClerkWebIdentityOptions["clerk"]) => {
  const hasAnyClerkKey = Boolean(
    clerk.secretKey || clerk.publishableKey || clerk.browserPublishableKey,
  );
  if (!hasAnyClerkKey) {
    return { status: "signed_out" as const };
  }
  if (!clerk.secretKey || !clerk.browserPublishableKey) {
    return { status: "unavailable" as const };
  }
  return currentAccount();
};

export const resolveAccountSession = async (
  database: DatabaseRunner,
  clerkUserId: string,
  session: AccountSession,
): Promise<ResolvedWebSession> => {
  const user = await database((db) => resolveAccountUser(db, clerkUserId));
  if (user.status === "disabled") {
    return { status: "unavailable" };
  }
  return {
    status: "authenticated",
    actor: { userId: user.userId },
    ...session,
  };
};

const resolveWebSessionState = (resolve: ResolveWebSession) =>
  withSpan("auth.resolve_web_session", async (span) => {
    let session: ResolvedWebSession;
    try {
      session = await resolve();
    } catch {
      span.setAttribute("error.type", "SessionResolutionError");
      session = { status: "unavailable" };
    }

    const authenticated = session.status === "authenticated" ? session : undefined;
    setSpanAttributes(span, {
      "merit.auth.mode": authenticated?.source ?? session.status,
      "merit.auth.status": session.status,
      "merit.auth.operator": authenticated?.operator ?? false,
    });
    return session;
  });

/** Resolve lazily inside Start's request context; never share this instance across requests. */
export const createWebIdentity = (resolve: ResolveWebSession) => {
  let sessionPromise: Promise<ResolvedWebSession> | undefined;

  const resolveSession = () => (sessionPromise ??= resolveWebSessionState(resolve));

  const currentIdentity = async (): Promise<Identity> => {
    const session = await resolveSession();
    return session.status === "authenticated"
      ? { status: session.status, actor: session.actor }
      : session;
  };

  const sessionForActor = async (actor: Actor) => {
    const session = await resolveSession();
    return session.status === "authenticated" && session.actor.userId === actor.userId
      ? session
      : undefined;
  };

  const profile = async (actor: Actor): Promise<Profile> =>
    (await sessionForActor(actor))?.readProfile?.() ?? { verifiedEmails: [], displayName: null };

  const organizationIdentity: OrganizationIdentity = {
    isOperator: async (actor) => (await sessionForActor(actor))?.operator ?? false,
    verifiedEmails: async (actor) => (await profile(actor)).verifiedEmails,
    displayName: async (actor) => (await profile(actor)).displayName,
  };

  return {
    currentIdentity,
    isGuest: async () => {
      const session = await resolveSession();
      return session.status === "authenticated" && session.source === "guest";
    },
    organizationIdentity,
  };
};

export const createClerkWebIdentity = ({
  database,
  guestToken,
  clerk,
  operatorUserIds,
}: ClerkWebIdentityOptions) => {
  const { isOperatorAccount, readProfile } = createClerkIdentitySupport(
    clerk.secretKey,
    operatorUserIds,
  );

  return createWebIdentity(async () => {
    const account = await resolveClerkAccount(clerk);
    if (account.status === "unavailable") {
      return account;
    }
    if (account.status === "authenticated") {
      return resolveAccountSession(database, account.clerkUserId, {
        source: "clerk",
        operator: isOperatorAccount(account.clerkUserId),
        readProfile: () => readProfile(account.clerkUserId),
      });
    }

    const guest = guestToken ? await database((db) => resolveGuestSession(db, guestToken)) : null;
    return guest
      ? { status: "authenticated", actor: { userId: guest.userId }, source: "guest" }
      : { status: "signed_out" };
  });
};
