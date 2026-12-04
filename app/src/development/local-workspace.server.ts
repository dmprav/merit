import type { DatabaseRunner } from "@merit/db";
import { localPersona, readLocalPersonCookie } from "@merit/grantmaking/examples/local-personas";
import { isLoopbackHostname } from "@merit/http";

import { createWebIdentity, resolveAccountSession } from "../server/identity.server";

export const allowsLocalWorkspaceRequest = (request: Request) => {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");

  return (
    isLoopbackHostname(url.hostname) &&
    url.protocol === "http:" &&
    (origin === null || origin === url.origin)
  );
};

// These fictional identities are only selected inside the loopback-only development mode.
export const createLocalWebIdentity = (request: Request, database: DatabaseRunner) => {
  const person = localPersona(readLocalPersonCookie(request.headers.get("cookie")));

  const readProfile = async () => ({ verifiedEmails: [person.email], displayName: person.name });

  return createWebIdentity(async () => {
    if (person.id === "manager") {
      return {
        status: "authenticated",
        actor: { userId: "local-workspace-manager" },
        source: "local",
        operator: false,
        readProfile,
      };
    }

    return resolveAccountSession(database, `local_${person.id}`, {
      source: "local",
      operator: person.id === "operator",
      readProfile,
    });
  });
};
