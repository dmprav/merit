import type { Identity } from "@merit/auth";
import { expireGuestSession } from "@merit/auth/server";
import type { DatabaseRunner } from "@merit/db";
import { reportError } from "@merit/telemetry/errors";

import { expiredGuestCookie } from "./demo.server";

type GuestRetirement = {
  guestToken: string | undefined;
  secureCookies: boolean;
  identity: {
    currentIdentity: () => Promise<Identity>;
    isGuest: () => Promise<boolean>;
  };
  database: DatabaseRunner;
};

/**
 * A verified account on this browser retires the anonymous bearer.
 * Leave the cookie in place when expiry fails so the next request can retry.
 */
export const retireGuestBearer = async (response: Response, input: GuestRetirement) => {
  const guestToken = input.guestToken;
  if (!guestToken) {
    return response;
  }

  const current = await input.identity.currentIdentity();
  if (current.status !== "authenticated" || (await input.identity.isGuest())) {
    return response;
  }

  try {
    await input.database((db) => expireGuestSession(db, guestToken));
  } catch (error) {
    reportError(error, { surface: "server", operation: "guest.retire" });
    return response;
  }

  const headers = new Headers(response.headers);
  headers.append("set-cookie", expiredGuestCookie(input.secureCookies));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};
