import { expect, it } from "vite-plus/test";

import { provenanceSchema } from "./index";

it("keeps an MCP client id exactly as given", () => {
  expect(provenanceSchema.parse({ interface: "mcp", clientId: " claude " })).toEqual({
    interface: "mcp",
    clientId: " claude ",
  });
});

it.each(["", " ", "\t\n", "\u00a0\ufeff"])("rejects the blank MCP client id %j", (clientId) => {
  expect(provenanceSchema.safeParse({ interface: "mcp", clientId }).success).toBe(false);
});
