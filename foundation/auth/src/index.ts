import { z } from "zod";

export const provenanceSchema = z.discriminatedUnion("interface", [
  z.object({ interface: z.literal("web") }),
  z.object({ interface: z.literal("mcp"), clientId: z.string().regex(/\S/) }),
]);

export type Provenance = z.infer<typeof provenanceSchema>;

/** The (interface, clientId) column pair that stores a provenance. */
export const encodeProvenanceColumns = (provenance?: Provenance | null) => ({
  interfaceValue: provenance?.interface ?? null,
  clientId: provenance?.interface === "mcp" ? provenance.clientId : null,
});

export const decodeProvenanceColumns = (
  interfaceValue: string | null,
  clientId: string | null,
): Provenance | undefined => {
  if (interfaceValue === "web") {
    return { interface: "web" };
  }
  if (interfaceValue === "mcp" && clientId) {
    return { interface: "mcp", clientId };
  }
  return undefined;
};

// Web adapters use the default. MCP adapters must supply verified client provenance.
export type Actor = { userId: string; provenance?: Provenance };

export const actorProvenance = (actor: Actor): Provenance =>
  actor.provenance ?? { interface: "web" };

export type Identity =
  | { status: "authenticated"; actor: Actor }
  | { status: "signed_out" | "unavailable" };

export class AuthenticationError extends Error {
  readonly reason: "unauthenticated" | "disabled" | "unavailable";
  constructor(reason: "unauthenticated" | "disabled" | "unavailable") {
    super(`Authentication ${reason}`);
    this.reason = reason;
  }
}
