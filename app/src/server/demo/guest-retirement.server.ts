import { expireGuestSession } from "@merit/auth/server";
import type { DatabaseRunner } from "@merit/db";
import type { Identity } from "@merit/identity";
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
 * Clear the cookie even when the row update fails, so sign-out cannot resume it here.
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
  }

  const headers = new Headers(response.headers);
  headers.append("set-cookie", expiredGuestCookie(input.secureCookies));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};
