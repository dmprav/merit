import type { Actor, Identity } from "@merit/identity";
import { reportError } from "@merit/telemetry/errors";

/** Authenticate at the interface boundary and keep unexpected failures private. */
export const withActor = async <T>(
  currentIdentity: () => Promise<Identity>,
  operation: (actor: Actor) => Promise<T>,
): Promise<T | { status: "signed_out" | "unavailable" }> => {
  try {
    const identity = await currentIdentity();
    if (identity.status !== "authenticated") {
      return { status: identity.status };
    }
    return await operation(identity.actor);
  } catch (error) {
    reportError(error, { surface: "auth", operation: "auth.withActor" });
    return { status: "unavailable" };
  }
};
