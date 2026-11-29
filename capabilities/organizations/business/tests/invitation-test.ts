import type { InvitationMessage } from "@merit/organizations/api";
import { databaseTest } from "@merit/test-support/database";

export const invitationTest = databaseTest
  .extend("runtimeUrl", { scope: "file" }, ({ database }) => database.createRuntimeConnection())
  // oxlint-disable-next-line no-empty-pattern -- Vitest requires destructured fixture dependencies.
  .extend("mail", ({}) => {
    const messages: InvitationMessage[] = [];
    const mail = {
      messages,
      sendingFails: false,
      sendInvitation: async (message: InvitationMessage) => {
        if (mail.sendingFails) {
          throw new Error("offline");
        }
        messages.push(message);
      },
    };

    return mail;
  });
