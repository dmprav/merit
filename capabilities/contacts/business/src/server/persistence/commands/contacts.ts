import { eq } from "drizzle-orm";

import type { Transaction } from "@merit/db";

import { contacts } from "../schema";

type StoredContact = typeof contacts.$inferSelect;

export const insertContact = (db: Transaction, values: typeof contacts.$inferInsert) =>
  db.insert(contacts).values(values);

/** Save the profile; the database assigns a new contact's public ID and never changes it. */
export const saveContactProfile = async (
  db: Transaction,
  before: StoredContact | null,
  after: Omit<StoredContact, "publicId">,
): Promise<StoredContact | null> => {
  if (
    before &&
    before.name === after.name &&
    before.email === after.email &&
    before.affiliation === after.affiliation &&
    before.archived === after.archived
  ) {
    return before;
  }

  if (before) {
    const { name, email, affiliation, archived, revision } = after;
    await db
      .update(contacts)
      .set({ name, email, affiliation, archived, revision })
      .where(eq(contacts.id, after.id));
    return { ...after, publicId: before.publicId };
  }

  // The id is globally unique, so a refused claim means another workspace holds it.
  const [inserted] = await db
    .insert(contacts)
    .values(after)
    .onConflictDoNothing({ target: contacts.id })
    .returning();
  return inserted ?? null;
};
