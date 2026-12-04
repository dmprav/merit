import { expect, it } from "vite-plus/test";

import { decodeProvenanceColumns, encodeProvenanceColumns } from "@merit/auth/persistence";
import type { Provenance } from "@merit/identity";

const provenances: Provenance[] = [
  { interface: "web" },
  { interface: "assistant" },
  { interface: "mcp", clientId: " claude " },
];

it.each(provenances)("round-trips $interface provenance through the columns", (provenance) => {
  const { interfaceValue, clientId } = encodeProvenanceColumns(provenance);
  expect(interfaceValue).toBe(provenance.interface);
  expect(clientId).toBe(provenance.interface === "mcp" ? provenance.clientId : null);
  expect(decodeProvenanceColumns(interfaceValue, clientId)).toEqual(provenance);
});

it("keeps historical rows with no provenance unattributed", () => {
  expect(encodeProvenanceColumns(undefined)).toEqual({ interfaceValue: null, clientId: null });
  expect(decodeProvenanceColumns(null, null)).toBeUndefined();
  expect(decodeProvenanceColumns("mcp", null)).toBeUndefined();
});
