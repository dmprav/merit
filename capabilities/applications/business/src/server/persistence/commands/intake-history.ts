import { and, eq } from "drizzle-orm";

import type { Transaction } from "@merit/db";

import { applicationCreationReceipts } from "../schema";

export const intakeCreationReceipt = async (
  db: Transaction,
  organizationId: string,
  requestId: string,
) =>
  (
    await db
      .select({ publicId: applicationCreationReceipts.publicId })
      .from(applicationCreationReceipts)
      .where(
        and(
          eq(applicationCreationReceipts.organizationId, organizationId),
          eq(applicationCreationReceipts.requestId, requestId),
        ),
      )
  )[0];
