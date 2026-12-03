import { vi } from "vite-plus/test";

import { clearDrafts } from "./src/index";
import { database } from "./src/indexed-db/database";
import * as storage from "./src/indexed-db/storage";
import { deferred } from "./tests/deferred";

/** Reset browser persistence between tests. */
export const resetDraftStorage = async () => {
  await clearDrafts();
};

/** Inspect recovery values without exposing database tables to consumer tests. */
export const readDraftStorage = async (
  scope: string,
  kind: string,
): Promise<Record<string, unknown>> => {
  const rows = await database.drafts.where("[scope+kind]").equals([scope, kind]).toArray();
  return Object.fromEntries(
    rows.filter((row) => row.value !== undefined).map((row) => [row.key, row.value]),
  );
};

/** Seed current-format recovery copies for consumer tests. */
export const seedDraftStorage = async (
  scope: string,
  kind: string,
  drafts: Record<string, unknown>,
) => {
  await database.drafts.bulkPut(
    Object.entries(drafts).map(([key, value]) => ({
      scope,
      kind,
      key,
      value,
      version: 1,
      token: crypto.randomUUID(),
    })),
  );
};

/** Control when recovery reads finish while using the real browser store for their contents. */
export const deferDraftRestoration = (...kinds: string[]) => {
  const gates = new Map(
    kinds.map((kind) => [kind, { hold: deferred<void>(), finished: deferred<void>() }] as const),
  );
  const read = storage.restoreDrafts;
  const spy = vi.spyOn(storage, "restoreDrafts").mockImplementation(async (scope, kind, format) => {
    const gate = gates.get(kind);
    try {
      await gate?.hold.promise;
      return await read(scope, kind, format);
    } finally {
      gate?.finished.resolve();
    }
  });
  return {
    resume: async (kind: string) => {
      const gate = gates.get(kind);
      gate?.hold.resolve();
      await gate?.finished.promise;
    },
    fail: (kind: string) => gates.get(kind)?.hold.reject(new Error("Storage unavailable")),
    restore: () => {
      for (const gate of gates.values()) {
        gate.hold.resolve();
      }
      spy.mockRestore();
    },
  };
};
