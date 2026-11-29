import { sha256Hex } from "@merit/crypto";
import type { Database } from "@merit/db";

import { accessRequestInput } from "../../api/commands";
import { recordAccessRequest } from "../persistence/commands/access-requests";

export const requestWorkspaceAccess = async (
  db: Database,
  input: { email: string },
  networkAddress: string,
) => {
  const parsed = accessRequestInput.safeParse(input);
  if (!parsed.success) {
    return { status: "invalid_input" } as const;
  }

  const source = `${Math.floor(Date.now() / 3600000)}:${networkAddress}`;
  const bucket = await sha256Hex(source);

  return db.transaction((tx) => recordAccessRequest(tx, parsed.data.email, bucket));
};
