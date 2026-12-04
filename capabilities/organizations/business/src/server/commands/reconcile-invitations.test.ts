import { expect, it } from "vite-plus/test";

import { reconcileOrganizationInvitations } from "./reconcile-invitations";

it("rethrows a keyring error instead of reporting undecryptable data", async () => {
  const result = reconcileOrganizationInvitations({
    database: async () => [{ invitationId: "invitation-1", ciphertext: "AAAA" }] as never,
    invitationKey: () => {
      throw new Error("INVITATION_TOKEN_KEY is required.");
    },
    start: async () => true,
  });
  await expect(result).rejects.toThrow("INVITATION_TOKEN_KEY is required.");
});
