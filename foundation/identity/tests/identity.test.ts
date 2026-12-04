import { expect, it } from "vite-plus/test";

import { actorProvenance, AuthenticationError, provenanceSchema } from "../src/index";

it.each(["web", "assistant"])("accepts %s provenance", (surface) => {
  expect(provenanceSchema.parse({ interface: surface })).toEqual({ interface: surface });
});

it("keeps an MCP client id exactly as given", () => {
  expect(provenanceSchema.parse({ interface: "mcp", clientId: " claude " })).toEqual({
    interface: "mcp",
    clientId: " claude ",
  });
});

it.each(["", " ", "\t\n", "\u00a0\ufeff"])("rejects the blank MCP client id %j", (clientId) => {
  expect(provenanceSchema.safeParse({ interface: "mcp", clientId }).success).toBe(false);
});

it("defaults actor provenance to web", () => {
  expect(actorProvenance({ userId: "user-1" })).toEqual({ interface: "web" });
});

it("preserves explicit actor provenance", () => {
  const provenance = { interface: "mcp", clientId: "claude" } as const;
  expect(actorProvenance({ userId: "user-1", provenance })).toBe(provenance);
});

it.each(["unauthenticated", "disabled", "unavailable"] as const)(
  "exposes the %s authentication failure",
  (reason) => {
    const error = new AuthenticationError(reason);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ reason, message: `Authentication ${reason}` });
  },
);
