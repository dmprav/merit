import { assert, expect, it, vi } from "vite-plus/test";

import { testAssistantOperations } from "../tests/operations";
import { createAssistantCatalog, type AssistantOperations } from "./catalog";

const actor = { userId: "manager" };
const workspaceSlug = "alder";
const workspace = {
  id: "alder-id",
  slug: workspaceSlug,
  name: "Alder",
  kind: "standard",
  role: "program_manager",
  administration: "none",
  canWorkOnGrants: true,
  canViewTeam: true,
  canAssessGrants: true,
  demoExpiresAt: null,
} as const;
// Identities the model has already seen in this conversation: an existing contact and an
// earlier creation. The services answer a known identity as a replay of that earlier record.
const existingContactId = "00000000-0000-4000-a000-000000000001";
const earlierRequestId = "00000000-0000-4000-a000-000000000002";
const roundId = "b8q3w5j7c2df";

const setup = () => {
  const ops = {
    ...testAssistantOperations(),
    readWorkspace: vi.fn<AssistantOperations["readWorkspace"]>().mockResolvedValue(workspace),
  };
  vi.mocked(ops.organizations.workspaceHomeUrl).mockReturnValue("https://merit.test/app/alder");
  vi.mocked(ops.grantmaking.readRound, { deep: true, partial: true }).mockResolvedValue({
    status: "ok",
    round: { roundId, title: "Community grants", preparationRevision: 1 },
  });
  return createAssistantCatalog(actor, workspaceSlug, ops);
};

it("never creates an approved contact under an identity the model copied from an existing one", async () => {
  const catalog = setup();
  const { preview } = await catalog.preview("create_contact", {
    contactId: existingContactId,
    details: { name: "New Person", email: "new@example.test", affiliation: "" },
  });
  assert(preview);
  expect(preview.input.contactId).toMatch(/^[0-9a-f-]{36}$/);
  expect(preview.input.contactId).not.toBe(existingContactId);
});

it.each([
  ["create_funding_round", { requestId: earlierRequestId, title: "Autumn" }],
  ["create_application", { requestId: earlierRequestId, roundId, title: "Second proposal" }],
] as const)(
  "never runs an approved %s under a request identity the model copied from an earlier creation",
  async (name, input) => {
    const catalog = setup();
    const { preview } = await catalog.preview(name, input);
    assert(preview);
    expect(preview.input.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(preview.input.requestId).not.toBe(earlierRequestId);
  },
);
