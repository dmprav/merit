import { Dexie, type Table } from "dexie";

export type StoredDraft = {
  scope: string;
  kind: string;
  key: string;
  token: string;
  version: number;
  value?: unknown;
  mixedBasis?: boolean;
  cleanClose?: boolean;
};

type DraftScope = { scope: string; epoch: string };

class DraftDatabase extends Dexie {
  declare drafts: Table<StoredDraft, [string, string, string]>;
  declare scopes: Table<DraftScope, string>;

  constructor() {
    super("merit-drafts");
  }
}

// Constructing the database does not open IndexedDB, including during server rendering.
export const database = new DraftDatabase();

database.version(1).stores({
  drafts: "[scope+kind+key], scope, [scope+kind]",
  scopes: "scope",
});

let deletingDatabase = false;

/** Remove every local draft when a scoped cleanup transaction cannot finish. */
export const deleteDraftDatabase = async () => {
  deletingDatabase = true;
  try {
    // Keep the singleton able to reopen. The default delete disables auto-open for the page.
    await database.delete({ disableAutoOpen: false });
  } finally {
    deletingDatabase = false;
  }
};

database.on("versionchange", () => {
  if (deletingDatabase) {
    return;
  }
  // Keep writing in memory instead of reloading a page that may contain unsaved work.
  database.close();
  return false;
});
