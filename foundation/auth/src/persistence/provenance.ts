import type { Provenance } from "@merit/identity";

/** The (interface, clientId) column pair that stores a provenance. */
export function encodeProvenanceColumns(provenance: Provenance): {
  interfaceValue: Provenance["interface"];
  clientId: string | null;
};
export function encodeProvenanceColumns(provenance?: Provenance | null): {
  interfaceValue: Provenance["interface"] | null;
  clientId: string | null;
};

export function encodeProvenanceColumns(provenance?: Provenance | null) {
  return {
    interfaceValue: provenance?.interface ?? null,
    clientId: provenance?.interface === "mcp" ? provenance.clientId : null,
  };
}

export const decodeProvenanceColumns = (
  interfaceValue: string | null,
  clientId: string | null,
): Provenance | undefined => {
  if (interfaceValue === "web" || interfaceValue === "assistant") {
    return { interface: interfaceValue };
  }
  if (interfaceValue === "mcp" && clientId) {
    return { interface: "mcp", clientId };
  }
  return undefined;
};
