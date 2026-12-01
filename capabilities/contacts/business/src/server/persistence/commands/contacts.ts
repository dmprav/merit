import { eq } from "drizzle-orm";

import type { Transaction } from "@merit/db";

import { contacts } from "../schema";

type StoredContact = typeof contacts.$inferSelect;

export const insertContact = (db: Transaction, values: typeof contacts.$inferInsert) =>
  db.insert(contacts).values(values);

export const saveContactProfile = async (
  db: Transaction,
  before: StoredContact | null,
  after: StoredContact,
) => {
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
    await db.update(contacts).set(after).where(eq(contacts.id, after.id));
    return after;
  }

  // The id is globally unique, so a refused claim means another workspace holds it.
  const inserted = await db
    .insert(contacts)
    .values(after)
    .onConflictDoNothing({ target: contacts.id })
    .returning({ id: contacts.id });
  return inserted.length > 0 ? after : null;
};
