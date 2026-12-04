import { act, renderHook, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { readDraftStorage } from "../../testing";
import { deferred } from "../../tests/deferred";
import { useDrafts, clearDrafts, retainDraftScopes, useRetainDraftPrincipal } from "../index";
import { database } from "../indexed-db/database";
import { clearStoredDrafts } from "../indexed-db/storage";
import * as storage from "../indexed-db/storage";
import { sessions } from "../sessions";

const schema = z.object({ text: z.string(), revision: z.number(), requestId: z.string() });
const format = { version: 1, schema };
const draft = { text: "Unfinished writing", revision: 3, requestId: "same-retry" };

const fieldSyncFormat = {
  version: 1,
  syncFields: true,
  schema: z.object({
    mixedBasis: z.literal(true).optional(),
    baseline: z.number(),
    value: z.object({ role: z.string(), administration: z.string() }),
  }),
};

const mount = (scope: string | undefined = "account", kind = "applications") =>
  renderHook(() => useDrafts(scope, kind, format));

type DraftView = Pick<ReturnType<typeof mount>, "result">;

const ready = async (view: DraftView) =>
  waitFor(() => expect(view.result.current.ready).toBe(true));

const saved = async (view: DraftView) =>
  waitFor(() => expect(view.result.current.status).toBe("saved"));

afterEach(() => vi.restoreAllMocks());

it("recovers writing and original save boundaries after session storage and the tab are gone", async () => {
  const first = mount();
  await ready(first);
  act(() => first.result.current.update(() => ({ "workspace/application": draft })));
  expect(first.result.current.status).toBe("saving");
  await saved(first);
  first.unmount();
  sessionStorage.clear();
  const reopened = mount();
  await ready(reopened);
  expect(reopened.result.current.drafts).toEqual({ "workspace/application": draft });
});

it("isolates account, workflow and workspace record identities", async () => {
  const first = mount();
  await ready(first);
  act(() => first.result.current.update(() => ({ "alder/application": draft })));
  await saved(first);
  const otherAccount = mount("someone-else");
  const otherWorkflow = mount("account", "contacts");
  await ready(otherAccount);
  await ready(otherWorkflow);
  expect(otherAccount.result.current.drafts).toEqual({});
  expect(otherWorkflow.result.current.drafts).toEqual({});
  expect(first.result.current.drafts["birch/application"]).toBeUndefined();
});

it("lets separate tabs persist different records without erasing sibling drafts", async () => {
  const first = mount();
  const second = mount();
  await ready(first);
  await ready(second);
  act(() => {
    first.result.current.update(() => ({ a: draft }));
    second.result.current.update(() => ({ b: { ...draft, text: "Other writing" } }));
  });
  await saved(first);
  await saved(second);
  const reopened = mount();
  await ready(reopened);
  expect(reopened.result.current.drafts).toEqual({
    a: draft,
    b: { ...draft, text: "Other writing" },
  });
});

it("preserves both the winning recovery copy and conflicting writing in the other tab", async () => {
  const first = mount();
  const second = mount();
  await ready(first);
  await ready(second);
  act(() => first.result.current.update(() => ({ record: draft })));
  await saved(first);
  const conflicting = { ...draft, text: "My other tab" };
  act(() => second.result.current.update(() => ({ record: conflicting })));
  await waitFor(() => expect(second.result.current.status).toBe("conflict"));
  expect(second.result.current.drafts.record).toEqual(conflicting);
  expect(second.result.current.storageUnavailable).toBe(true);
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
  act(() => second.result.current.update(() => ({ record: undefined })));
  await saved(second);
  const reopened = mount();
  await ready(reopened);
  expect(reopened.result.current.drafts.record).toEqual(draft);
});

it("prevents an old tab from resurrecting a discarded draft", async () => {
  const first = mount();
  await ready(first);
  act(() => first.result.current.update(() => ({ record: draft })));
  await saved(first);
  const second = mount();
  await ready(second);
  act(() => first.result.current.update(() => ({ record: undefined })));
  await saved(first);
  act(() => second.result.current.update(() => ({ record: { ...draft, text: "Stale edit" } })));
  await waitFor(() => expect(second.result.current.status).toBe("conflict"));
  const reopened = mount();
  await ready(reopened);
  expect(reopened.result.current.drafts).toEqual({});
});

it("clears queued writes and memory for the chosen scope while leaving other work recoverable", async () => {
  const real = mount("real");
  const demo = mount("demo");
  await ready(real);
  await ready(demo);
  act(() => real.result.current.update(() => ({ record: draft })));
  await saved(real);
  await act(async () => {
    demo.result.current.update(() => ({ record: draft }));
    expect(await clearDrafts("demo")).toBe(true);
  });
  expect(demo.result.current.drafts).toEqual({});
  expect(demo.result.current.status).toBe("cleared");
  const reopened = mount("demo");
  await ready(reopened);
  expect(reopened.result.current.drafts).toEqual({});
  expect(real.result.current.drafts.record).toEqual(draft);
  await act(async () => {
    await clearDrafts();
  });
  expect(real.result.current.drafts).toEqual({});
});

it("retains writing in memory after a failed write and persists it when storage recovers", async () => {
  const view = mount();
  await ready(view);
  const write = vi.spyOn(database.drafts, "put").mockRejectedValue(new Error("Quota"));
  act(() => view.result.current.update(() => ({ record: draft })));
  await waitFor(() => expect(view.result.current.status).toBe("unavailable"));
  expect(view.result.current.drafts.record).toEqual(draft);
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
  write.mockRestore();
  act(() => view.result.current.update((current) => current));
  await saved(view);
  const reopened = mount();
  await ready(reopened);
  expect(reopened.result.current.drafts.record).toEqual(draft);
});

it("finishes a failed restoration and protects unseen saved data when storage recovers", async () => {
  const first = mount();
  await ready(first);
  act(() => first.result.current.update(() => ({ record: draft })));
  await saved(first);
  const read = vi.spyOn(database.scopes, "get").mockRejectedValue(new Error("Unavailable"));
  const second = mount();
  await ready(second);
  expect(second.result.current.status).toBe("unavailable");
  read.mockRestore();
  act(() =>
    second.result.current.update(() => ({ record: { ...draft, text: "Unseen overwrite" } })),
  );
  await waitFor(() => expect(second.result.current.status).toBe("conflict"));
  second.unmount();
  const reopened = mount();
  await ready(reopened);
  expect(reopened.result.current.drafts.record).toEqual(draft);
});

it("keeps unscoped previews in memory without accessing browser storage", () => {
  const open = vi.spyOn(database, "transaction");
  const view = renderHook(() => useDrafts(undefined, "applications", format));
  act(() => view.result.current.update(() => ({ record: draft })));
  expect(view.result.current).toMatchObject({
    drafts: { record: draft },
    status: "memory",
    ready: true,
  });
  expect(open).not.toHaveBeenCalled();
});

it("finishes the previous editor's queued write before restoring after navigation", async () => {
  const first = mount();
  await ready(first);
  act(() => first.result.current.update(() => ({ record: draft })));
  first.unmount();
  const second = mount();
  await ready(second);
  expect(second.result.current.drafts.record).toEqual(draft);
});

it.each([undefined, "account"])(
  "rejects stale writes after another browser context clears %s",
  async (scope) => {
    const first = mount();
    await ready(first);
    act(() => first.result.current.update(() => ({ record: draft })));
    await saved(first);
    // Another browser has its own mounted-store registry and only shares IndexedDB.
    await clearStoredDrafts(scope);
    const reopened = mount();
    await ready(reopened);
    act(() => first.result.current.update(() => ({ record: { ...draft, text: "Late edit" } })));
    await waitFor(() => expect(first.result.current.status).toBe("cleared"));
    expect(first.result.current.drafts).toEqual({});
    expect(await database.drafts.count()).toBe(0);
  },
);

it.each([0, 2])(
  "preserves incompatible payload version %s while saving another record",
  async (version) => {
    const first = mount();
    await ready(first);
    act(() => first.result.current.update(() => ({ record: draft })));
    await saved(first);
    first.unmount();
    await database.drafts.update(["account", "applications", "record"], { version });
    const stored = await database.drafts.get(["account", "applications", "record"]);
    const next = mount();
    await ready(next);
    expect(next.result.current.status).toBe("unavailable");
    expect(next.result.current.storageUnavailable).toBe(false);
    expect(next.result.current.drafts).toEqual({});
    act(() => next.result.current.update(() => ({ another: draft })));
    await waitFor(async () =>
      expect((await database.drafts.get(["account", "applications", "another"]))?.value).toEqual(
        draft,
      ),
    );
    expect(next.result.current.status).toBe("unavailable");
    expect(next.result.current.storageUnavailable).toBe(false);
    expect(await database.drafts.get(["account", "applications", "record"])).toEqual(stored);
  },
);

it("resets synchronously when the hook's account scope changes", async () => {
  const view = renderHook(({ scope }) => useDrafts(scope, "applications", format), {
    initialProps: { scope: "account" },
  });
  await ready(view);
  act(() => view.result.current.update(() => ({ record: draft })));
  await saved(view);
  view.rerender({ scope: "other-account" });
  expect(view.result.current.drafts).toEqual({});
  await ready(view);
  expect(view.result.current.drafts).toEqual({});
});

it("allows leaving while a pristine opening or clean close is being stored", async () => {
  const view = mount();
  await ready(view);
  // An unrelated committed draft has no bearing on this pending write.
  act(() => view.result.current.update(() => ({ other: draft })));
  await saved(view);
  for (const record of [draft, undefined]) {
    act(() => view.result.current.update((current) => ({ ...current, record }), true));
    expect(view.result.current.status).toBe("saving");
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(false);
    await saved(view);
  }
});

it("warns before leaving while persistence is pending, and stops after commitment", async () => {
  const view = mount();
  await ready(view);
  act(() => view.result.current.update(() => ({ record: draft })));
  const pending = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(pending);
  expect(pending.defaultPrevented).toBe(true);
  await saved(view);
  const committed = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(committed);
  expect(committed.defaultPrevented).toBe(false);
});

it("protects an explicit discard until the stored draft is removed", async () => {
  const view = mount();
  await ready(view);
  act(() => view.result.current.update(() => ({ record: draft })));
  await saved(view);
  act(() => view.result.current.update(() => ({ record: undefined })));
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
  await saved(view);
  const finished = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(finished);
  expect(finished.defaultPrevented).toBe(false);
});

it.each([false, true])(
  "retains unload protection for a failed removal only after an explicit discard (pristine: %s)",
  async (pristine) => {
    const view = mount();
    await ready(view);
    act(() => view.result.current.update(() => ({ record: draft }), pristine));
    await saved(view);
    const write = vi.spyOn(database.drafts, "put").mockRejectedValue(new Error("Unavailable"));
    act(() => view.result.current.update(() => ({}), pristine));
    await waitFor(() => expect(view.result.current.status).toBe("unavailable"));
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(!pristine);
    write.mockRestore();
    if (!pristine) {
      act(() => view.result.current.update(() => ({ other: draft })));
      await saved(view);
      const finished = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(finished);
      expect(finished.defaultPrevented).toBe(false);
      const reopened = mount();
      await ready(reopened);
      expect(reopened.result.current.drafts.record).toBeUndefined();
    }
  },
);

it("keeps recovery and cleanup registered through Strict Mode's effect remount", async () => {
  const view = renderHook(() => useDrafts("account", "applications", format), {
    wrapper: StrictMode,
  });
  await ready(view);
  act(() => view.result.current.update(() => ({ record: draft })));
  await saved(view);
  await act(async () => {
    expect(await clearDrafts("account")).toBe(true);
  });
  expect(view.result.current.drafts).toEqual({});
  expect(view.result.current.status).toBe("cleared");
});

it("removes the browser unload warning when an editor unmounts", async () => {
  const view = mount();
  await ready(view);
  const write = vi.spyOn(database.drafts, "put").mockRejectedValue(new Error("Quota"));
  act(() => view.result.current.update(() => ({ record: draft })));
  await waitFor(() => expect(view.result.current.status).toBe("unavailable"));
  view.unmount();
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(false);
  write.mockRestore();
});

it("reports failed account cleanup while still removing mounted drafts from memory", async () => {
  const view = mount();
  await ready(view);
  act(() => view.result.current.update(() => ({ record: draft })));
  await saved(view);
  const blocked = vi.spyOn(database.scopes, "clear").mockRejectedValue(new Error("Blocked"));
  const removed = vi.spyOn(database, "delete").mockRejectedValue(new Error("Blocked"));
  await act(async () => {
    expect(await clearDrafts()).toBe(false);
  });
  expect(view.result.current.drafts).toEqual({});
  expect(view.result.current.status).toBe("cleared");
  blocked.mockRestore();
  removed.mockRestore();
});

it("deletes the draft database when scoped cleanup cannot finish", async () => {
  const view = mount();
  await ready(view);
  act(() => view.result.current.update(() => ({ record: draft })));
  await saved(view);
  const blocked = vi.spyOn(database.scopes, "clear").mockRejectedValue(new Error("Blocked"));
  await act(async () => {
    expect(await clearDrafts()).toBe(true);
  });
  expect(view.result.current.status).toBe("cleared");
  blocked.mockRestore();
  expect(await database.drafts.count()).toBe(0);
});

it("keeps the adopted account and its demo drafts, and drops every other account", async () => {
  const kept = mount("account-b");
  const demo = mount("account-b:demo:workshop");
  const other = mount("account-a");
  const otherDemo = mount("account-a:demo:workshop");
  const lookalike = mount("account-b-extra");
  for (const view of [kept, demo, other, otherDemo, lookalike]) {
    await ready(view);
    act(() => view.result.current.update(() => ({ record: draft })));
    await saved(view);
  }

  await act(async () => {
    expect(await retainDraftScopes("account-b")).toBe(true);
  });

  expect(kept.result.current.drafts.record).toEqual(draft);
  expect(kept.result.current.status).toBe("saved");
  expect(demo.result.current.drafts.record).toEqual(draft);
  expect(other.result.current.status).toBe("cleared");
  expect(otherDemo.result.current.status).toBe("cleared");
  expect(lookalike.result.current.status).toBe("cleared");
  expect(await database.drafts.where("scope").equals("account-a").count()).toBe(0);
  expect(await database.drafts.where("scope").equals("account-b").count()).toBe(1);
  expect(await database.drafts.where("scope").equals("account-b:demo:workshop").count()).toBe(1);
  expect(await database.drafts.where("scope").equals("account-b-extra").count()).toBe(0);
});

it("drops a retention that a newer principal has superseded", async () => {
  const current = mount("later-account");
  const previous = mount("earlier-account");
  for (const view of [current, previous]) {
    await ready(view);
    act(() => view.result.current.update(() => ({ record: draft })));
    await saved(view);
  }
  const release = deferred<void>();
  const invalidate = sessions.invalidateWhere.bind(sessions);
  const waited = vi.spyOn(sessions, "invalidateWhere").mockImplementation(async (match) => {
    await release.promise;
    return invalidate(match);
  });
  let principal = "earlier-account";
  const stale = retainDraftScopes("earlier-account", () => principal === "earlier-account");
  principal = "later-account";
  release.resolve();

  await act(async () => {
    expect(await stale).toBe(false);
    expect(await retainDraftScopes("later-account")).toBe(true);
  });
  waited.mockRestore();
  expect(await database.drafts.where("scope").equals("later-account").count()).toBe(1);
  expect(await database.drafts.where("scope").equals("earlier-account").count()).toBe(0);
  current.unmount();
  previous.unmount();
});

it("retains again when the shell returns to an account", async () => {
  const home = mount("home-account");
  const other = mount("other-account");
  for (const view of [home, other]) {
    await ready(view);
    act(() => view.result.current.update(() => ({ record: draft })));
    await saved(view);
  }
  const adoption = renderHook(({ userId }: { userId: string }) => useRetainDraftPrincipal(userId), {
    initialProps: { userId: "home-account" },
  });
  await waitFor(async () => {
    expect(await database.drafts.where("scope").equals("other-account").count()).toBe(0);
  });
  other.unmount();
  const returned = mount("other-account");
  await ready(returned);
  act(() => returned.result.current.update(() => ({ record: draft })));
  await saved(returned);

  const release = deferred<void>();
  const invalidate = sessions.invalidateWhere.bind(sessions);
  const waited = vi.spyOn(sessions, "invalidateWhere").mockImplementation(async (match) => {
    await release.promise;
    return invalidate(match);
  });
  adoption.rerender({ userId: "other-account" });
  adoption.rerender({ userId: "home-account" });
  release.resolve();

  await waitFor(async () => {
    expect(await database.drafts.where("scope").equals("other-account").count()).toBe(0);
  });
  expect(await database.drafts.where("scope").equals("home-account").count()).toBe(1);
  waited.mockRestore();
  adoption.unmount();
  home.unmount();
  returned.unmount();
});

it("does not erase the database when a superseded retention's cleanup fails", async () => {
  const kept = mount("later-account");
  await ready(kept);
  act(() => kept.result.current.update(() => ({ record: draft })));
  await saved(kept);
  let current = true;
  const blocked = vi.spyOn(database, "transaction").mockImplementation(() => {
    current = false;
    throw new Error("Blocked");
  });

  expect(await retainDraftScopes("earlier-account", () => current)).toBe(false);

  blocked.mockRestore();
  expect(await database.drafts.where("scope").equals("later-account").count()).toBe(1);
  kept.unmount();
});

it("does not delete drafts when the principal changes inside the retention transaction", async () => {
  const kept = mount("later-account");
  await ready(kept);
  act(() => kept.result.current.update(() => ({ record: draft })));
  await saved(kept);
  let current = true;
  const readScopes = database.scopes.toCollection.bind(database.scopes);
  const waited = vi.spyOn(database.scopes, "toCollection").mockImplementation(() => {
    current = false;
    return readScopes();
  });

  expect(await retainDraftScopes("earlier-account", () => current)).toBe(false);

  waited.mockRestore();
  expect(await database.drafts.where("scope").equals("later-account").count()).toBe(1);
  kept.unmount();
});

it("clears an open editor when another context removes its scope", async () => {
  const view = mount();
  await ready(view);
  act(() => view.result.current.update(() => ({ record: draft })));
  await saved(view);
  await clearStoredDrafts("account");
  await waitFor(() => expect(view.result.current.status).toBe("cleared"));
  expect(view.result.current.drafts).toEqual({});
});

it("does not restore or write drafts when cleanup interrupts a storage retry", async () => {
  const read = vi.spyOn(storage, "restoreDrafts").mockRejectedValue(new Error("Unavailable"));
  const write = vi.spyOn(storage, "writeDrafts");
  const view = mount();
  await ready(view);
  const restored = {
    epoch: "previous-account",
    drafts: { record: draft },
    tokens: new Map([["record", "previous-token"]]),
    incompatible: new Set<string>(),
  };
  let finish!: (value: typeof restored) => void;
  read.mockReturnValueOnce(new Promise<typeof restored>((resolve) => (finish = resolve)));
  act(() => view.result.current.update(() => ({ record: draft })));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  let cleared!: Promise<boolean>;
  act(() => {
    cleared = clearDrafts("account");
  });
  expect(view.result.current.drafts).toEqual({});
  await act(async () => {
    finish(restored);
    expect(await cleared).toBe(true);
  });
  expect(write).not.toHaveBeenCalled();
  expect(view.result.current.drafts).toEqual({});
  expect(view.result.current.status).toBe("cleared");
});

it("tracks per-key conflicts and lets a tab either adopt the stored draft or overwrite it", async () => {
  const first = mount();
  const second = mount();
  await ready(first);
  await ready(second);

  act(() => first.result.current.update(() => ({ a: draft, b: draft })));
  await saved(first);

  const tab2 = { ...draft, text: "Tab 2 edit" };
  act(() => second.result.current.update(() => ({ a: tab2, b: { ...draft, text: "Tab 2 b" } })));
  await waitFor(() => expect(second.result.current.status).toBe("conflict"));
  expect([...second.result.current.conflicts].sort()).toEqual(["a", "b"]);

  act(() => {
    void second.result.current.resolveConflict("a", "use_stored");
  });
  await waitFor(() => expect(second.result.current.drafts.a).toEqual(draft));
  expect(second.result.current.conflicts.has("a")).toBe(false);
  expect(second.result.current.conflicts.has("b")).toBe(true);

  act(() => {
    void second.result.current.resolveConflict("b", "keep");
  });
  await saved(second);
  expect(second.result.current.conflicts.size).toBe(0);

  const reopened = mount();
  await ready(reopened);
  expect(reopened.result.current.drafts).toEqual({
    a: draft,
    b: { ...draft, text: "Tab 2 b" },
  });
});

const discardWhileUnavailable = async (editor: ReturnType<typeof mountFieldSync>) => {
  const blocked = vi.spyOn(database.drafts, "put").mockRejectedValue(new Error("Unavailable"));
  try {
    act(() => editor.result.current.update(() => ({ member: undefined })));
    await waitFor(() => expect(editor.result.current.status).toBe("unavailable"));
  } finally {
    blocked.mockRestore();
  }
};

const mountFieldSync = () =>
  renderHook(() => useDrafts("account", "scout-access", fieldSyncFormat));

const memberSeed = { baseline: 1, value: { role: "program_manager", administration: "none" } };
const memberEdit = { baseline: 1, value: { role: "reviewer", administration: "none" } };

const editedMember = async () => {
  const editor = mountFieldSync();
  await waitFor(() => expect(editor.result.current.ready).toBe(true));
  act(() => editor.result.current.update(() => ({ member: memberSeed })));
  act(() => editor.result.current.update(() => ({ member: memberEdit })));
  await waitFor(() => expect(editor.result.current.status).toBe("saved"));
  return editor;
};

it("does not bring back writing the person discarded while storage was unavailable", async () => {
  const editor = await editedMember();
  await discardWhileUnavailable(editor);
  expect(editor.result.current.drafts.member).toBeUndefined();

  // Storage recovers. The editor reopens from the server values and the person changes
  // a different field than the discarded one.
  const expected = {
    baseline: 1,
    value: { role: "program_manager", administration: "administrator" },
  };
  act(() => editor.result.current.update(() => ({ member: memberSeed })));
  act(() => editor.result.current.update(() => ({ member: expected })));
  await waitFor(() => expect(editor.result.current.status).toBe("saved"));

  expect(editor.result.current.drafts.member).toEqual(expected);
  expect((await readDraftStorage("account", "scout-access")).member).toEqual(expected);
});

it("finishes a failed discard when the next update does not reseed the same draft", async () => {
  const editor = await editedMember();
  await discardWhileUnavailable(editor);

  act(() => editor.result.current.update((current) => ({ ...current, other: memberSeed })));
  await waitFor(() => expect(editor.result.current.status).toBe("saved"));

  expect(editor.result.current.drafts.member).toBeUndefined();
  expect((await readDraftStorage("account", "scout-access")).member).toBeUndefined();

  act(() => editor.result.current.update((current) => current));
  await waitFor(() => expect(editor.result.current.status).toBe("saved"));
  expect(editor.result.current.drafts.member).toBeUndefined();
  expect((await readDraftStorage("account", "scout-access")).member).toBeUndefined();
});

it.each([
  ["discards", false],
  ["clean-closes", true],
])(
  "does not conflict when another tab %s the draft whose discard failed here",
  async (_, cleanClose) => {
    const first = await editedMember();
    const second = mountFieldSync();
    await waitFor(() => expect(second.result.current.drafts.member).toEqual(memberEdit));

    await discardWhileUnavailable(first);
    act(() => second.result.current.update(() => ({ member: undefined }), cleanClose));
    await waitFor(() => expect(second.result.current.status).toBe("saved"));

    act(() => first.result.current.update(() => ({ member: memberSeed })));
    await waitFor(() => expect(first.result.current.status).toBe("saved"));

    expect(first.result.current.conflicts.size).toBe(0);
    // A clean close lets the same editor lifetime seed again; a discard stays discarded.
    expect((await readDraftStorage("account", "scout-access")).member).toEqual(
      cleanClose ? memberSeed : undefined,
    );
  },
);

const noteFormat = {
  version: 1,
  syncFields: true,
  schema: z.object({
    mixedBasis: z.literal(true).optional(),
    baseline: z.number(),
    value: z.object({ role: z.string(), administration: z.string(), note: z.string() }),
  }),
};

const mountNotes = () => renderHook(() => useDrafts("account", "scout-access", noteFormat));

const noteSeed = {
  baseline: 1,
  value: { role: "program_manager", administration: "none", note: "" },
};

const withFields = (fields: Partial<typeof noteSeed.value>) => ({
  ...noteSeed,
  value: { ...noteSeed.value, ...fields },
});

const editedNotes = async () => {
  const editor = mountNotes();
  await waitFor(() => expect(editor.result.current.ready).toBe(true));
  act(() => editor.result.current.update(() => ({ member: noteSeed })));
  act(() => editor.result.current.update(() => ({ member: withFields({ role: "reviewer" }) })));
  await waitFor(() => expect(editor.result.current.status).toBe("saved"));
  return editor;
};

const whileUnavailable = async (editor: ReturnType<typeof mountNotes>, steps: (() => void)[]) => {
  const blocked = vi.spyOn(database.drafts, "put").mockRejectedValue(new Error("Unavailable"));
  try {
    for (const step of steps) {
      act(step);
      await waitFor(() => expect(editor.result.current.status).toBe("unavailable"));
    }
  } finally {
    blocked.mockRestore();
  }
};

const storedMember = async () => (await readDraftStorage("account", "scout-access")).member;

it("keeps a field edited after a failed discard when another tab changed the draft meanwhile", async () => {
  const first = await editedNotes();
  const second = mountNotes();
  await waitFor(() => expect(second.result.current.drafts.member?.value.role).toBe("reviewer"));

  await whileUnavailable(first, [
    () => first.result.current.update(() => ({ member: undefined })),
    () => first.result.current.update(() => ({ member: noteSeed })),
    () => first.result.current.update(() => ({ member: withFields({ administration: "admin" }) })),
  ]);

  act(() =>
    second.result.current.update((current) => ({
      member: { ...current.member!, value: { ...current.member!.value, role: "lead" } },
    })),
  );
  await waitFor(() => expect(second.result.current.status).toBe("saved"));

  const expected = withFields({ role: "lead", administration: "admin", note: "B" });
  act(() =>
    first.result.current.update(() => ({
      member: withFields({ administration: "admin", note: "B" }),
    })),
  );
  await waitFor(() => expect(first.result.current.status).toBe("saved"));

  expect(await storedMember()).toEqual(expected);
  expect(first.result.current.drafts.member).toEqual(expected);
});

it("keeps another tab's field when the editor reopened on a newer baseline after a failed discard", async () => {
  const first = await editedNotes();
  const second = mountNotes();
  await waitFor(() => expect(second.result.current.drafts.member?.value.role).toBe("reviewer"));

  const reopened = { ...noteSeed, baseline: 2 };
  await whileUnavailable(first, [
    () => first.result.current.update(() => ({ member: undefined })),
    () => first.result.current.update(() => ({ member: reopened })),
    () =>
      first.result.current.update(() => ({
        member: { ...reopened, value: { ...reopened.value, administration: "admin" } },
      })),
  ]);

  act(() =>
    second.result.current.update((current) => ({
      member: { ...current.member!, value: { ...current.member!.value, role: "lead" } },
    })),
  );
  await waitFor(() => expect(second.result.current.status).toBe("saved"));

  act(() =>
    first.result.current.update(() => ({
      member: { ...reopened, value: { ...reopened.value, administration: "admin", note: "B" } },
    })),
  );
  await waitFor(() => expect(first.result.current.status).toBe("saved"));

  expect(await storedMember()).toMatchObject({
    value: { role: "lead", administration: "admin", note: "B" },
  });
});

it("stores only the fields changed after a discard when every retry of the discard fails", async () => {
  const editor = await editedNotes();
  await whileUnavailable(editor, [
    () => editor.result.current.update(() => ({ member: undefined })),
    () => editor.result.current.update(() => ({ member: noteSeed })),
    () => editor.result.current.update(() => ({ member: withFields({ administration: "admin" }) })),
  ]);

  const expected = withFields({ administration: "admin", note: "B" });
  act(() => editor.result.current.update(() => ({ member: expected })));
  await waitFor(() => expect(editor.result.current.status).toBe("saved"));

  expect(await storedMember()).toEqual(expected);
  expect(editor.result.current.drafts.member).toEqual(expected);
});

it("does not bring back a field edit that failed to save when the draft is then discarded", async () => {
  const editor = await editedNotes();
  await whileUnavailable(editor, [
    () => editor.result.current.update(() => ({ member: withFields({ role: "lead" }) })),
    () => editor.result.current.update(() => ({ member: undefined })),
  ]);

  const expected = withFields({ note: "B" });
  act(() => editor.result.current.update(() => ({ member: noteSeed })));
  act(() => editor.result.current.update(() => ({ member: expected })));
  await waitFor(() => expect(editor.result.current.status).toBe("saved"));

  expect(await storedMember()).toEqual(expected);
});

it("still discards the draft when the retry of a failed discard fails again", async () => {
  const editor = await editedNotes();
  await whileUnavailable(editor, [
    () => editor.result.current.update(() => ({ member: undefined })),
    () => editor.result.current.update(() => ({ member: undefined })),
  ]);

  act(() => editor.result.current.update((current) => ({ ...current, other: noteSeed })));
  await waitFor(() => expect(editor.result.current.status).toBe("saved"));

  expect(editor.result.current.drafts.member).toBeUndefined();
  expect(await storedMember()).toBeUndefined();
});

it("ends the draft lifetime when a discard follows a clean close that failed", async () => {
  const first = await editedMember();

  const blocked = vi.spyOn(database.drafts, "put").mockRejectedValue(new Error("Unavailable"));
  try {
    act(() => first.result.current.update(() => ({ member: undefined }), true));
    await waitFor(() => expect(first.result.current.status).toBe("unavailable"));
  } finally {
    blocked.mockRestore();
  }
  act(() => first.result.current.update(() => ({ member: undefined })));
  await waitFor(() => expect(first.result.current.status).toBe("saved"));

  // The explicit discard ends the lifetime, so a peer from the old lifetime cannot continue it.
  const row = await database.drafts.get(["account", "scout-access", "member"]);
  expect(row?.value).toBeUndefined();
  expect(row?.cleanClose).toBeFalsy();
});

it("keeps a field edited after a discard when the retried discard commits and the edit fails again", async () => {
  const editor = await editedNotes();
  await whileUnavailable(editor, [
    () => editor.result.current.update(() => ({ member: undefined })),
    () => editor.result.current.update(() => ({ member: noteSeed })),
    () => editor.result.current.update(() => ({ member: withFields({ administration: "admin" }) })),
  ]);
  const other = mountNotes();
  await waitFor(() => expect(other.result.current.ready).toBe(true));

  // The retried discard commits, then the write that carries the note edit fails.
  const real = database.drafts.put.bind(database.drafts);
  const flaky = vi
    .spyOn(database.drafts, "put")
    .mockRejectedValue(new Error("Unavailable"))
    .mockImplementationOnce(real);
  try {
    act(() =>
      editor.result.current.update(() => ({
        member: withFields({ administration: "admin", note: "B" }),
      })),
    );
    await waitFor(() => expect(editor.result.current.status).toBe("unavailable"));
  } finally {
    flaky.mockRestore();
  }

  // Another tab seeds the cleared record in the same lifetime before the next retry.
  const stored = await storedMember();
  expect(stored).toBeUndefined();
  act(() => other.result.current.update(() => ({ member: noteSeed })));
  await waitFor(() => expect(other.result.current.status).toBe("saved"));

  act(() =>
    editor.result.current.update(() => ({
      member: withFields({ administration: "admin", note: "C" }),
    })),
  );
  await waitFor(() => expect(editor.result.current.status).toBe("saved"));
  expect(await storedMember()).toMatchObject({ value: { administration: "admin" } });
});

it.each(["field delta", "token retry"] as const)(
  "commits sibling edits when a %s encounters an incompatible row",
  async (mode) => {
    await storage.restoreDrafts("account", "team", fieldSyncFormat);
    const local = { value: { role: "member", administration: "none" }, baseline: 1 };
    await database.drafts.put({
      scope: "account",
      kind: "team",
      key: "bad",
      version: 2,
      value: local,
      token: "former",
    });
    const result = await storage.writeDrafts(
      "account",
      "team",
      (await database.scopes.get("account"))?.epoch,
      fieldSyncFormat,
      [
        mode === "field delta"
          ? { key: "bad", token: "former", previous: local, value: local }
          : { key: "bad", token: "former", value: local },
        { key: "good", previous: undefined, value: local },
      ],
    );
    expect(result).toMatchObject({ status: "saved", incompatible: new Set(["bad"]) });
    expect(await database.drafts.get(["account", "team", "bad"])).toMatchObject({
      version: 2,
      token: "former",
    });
    expect(await database.drafts.get(["account", "team", "good"])).toMatchObject({ value: local });
  },
);

it("clears a reviewed unreadable copy when a synchronized editor discards it", async () => {
  const key: [string, string, string] = ["account", "scout-access", "member"];
  await storage.restoreDrafts("account", "scout-access", fieldSyncFormat);
  await database.drafts.put({
    scope: "account",
    kind: "scout-access",
    key: "member",
    version: 1,
    value: { role: "member" },
    token: "former",
  });
  const editor = mountFieldSync();
  await waitFor(() => expect(editor.result.current.status).toBe("unavailable"));

  act(() => editor.result.current.update(() => ({ member: memberSeed }), true));
  act(() => editor.result.current.update(() => ({ member: memberEdit })));
  act(() => editor.result.current.update(() => ({ member: undefined })));

  await waitFor(() => expect(editor.result.current.status).not.toBe("saving"));
  expect(await database.drafts.get(key)).toMatchObject({ value: undefined });
  expect(editor.result.current.status).toBe("saved");
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(false);

  act(() => editor.result.current.update(() => ({ member: memberEdit })));
  await waitFor(() => expect(editor.result.current.status).toBe("saved"));
  expect(await readDraftStorage("account", "scout-access")).toEqual({ member: memberEdit });
});

it.each([
  { removal: "a stale discard", token: "member:former", cleanClose: false },
  { removal: "a clean close", token: "member:current", cleanClose: true },
])("preserves unreadable writing after $removal", async ({ token, cleanClose }) => {
  const { epoch } = await storage.restoreDrafts("account", "team", fieldSyncFormat);
  const unreadable = {
    scope: "account",
    kind: "team",
    key: "member",
    version: 2,
    value: memberEdit,
    token: "member:current",
  };
  await database.drafts.put(unreadable);
  await storage.writeDrafts("account", "team", epoch, fieldSyncFormat, [
    { key: "member", token, previous: memberSeed, value: undefined, cleanClose },
  ]);
  expect(await database.drafts.get(["account", "team", "member"])).toEqual(unreadable);
});

it("retains each edited field until an incompatible peer record becomes writable again", async () => {
  const local = { value: { role: "member", administration: "none" }, baseline: 1 };
  const editor = renderHook(() => useDrafts("account", "team", fieldSyncFormat));
  await waitFor(() => expect(editor.result.current.status).toBe("saved"));
  act(() => editor.result.current.update(() => ({ member: local })));
  await waitFor(() => expect(editor.result.current.status).toBe("saved"));

  const key: [string, string, string] = ["account", "team", "member"];
  const write = storage.writeDrafts;
  vi.spyOn(storage, "writeDrafts").mockImplementationOnce(async (...args) => {
    await database.drafts.update(key, { version: 2 });
    return write(...args);
  });
  const first = { ...local, value: { ...local.value, role: "reviewer" } };
  act(() => editor.result.current.update(() => ({ member: first, sibling: local })));
  await waitFor(() => expect(editor.result.current.status).toBe("unavailable"));
  expect(await database.drafts.get(["account", "team", "sibling"])).toMatchObject({ value: local });
  const next = { ...first, value: { ...first.value, administration: "manager" } };
  act(() => editor.result.current.update((prior) => ({ ...prior, member: next })));
  await waitFor(() => expect(editor.result.current.status).toBe("unavailable"));

  await database.drafts.update(key, { version: 1 });
  act(() => editor.result.current.update((prior) => ({ ...prior })));
  await waitFor(() => expect(editor.result.current.status).toBe("saved"));
  expect(await database.drafts.get(key)).toMatchObject({ value: next });
});

it("reports a stopped peer subscription while keeping edits available", async () => {
  const read = vi
    .spyOn(storage, "readCurrentDrafts")
    .mockRejectedValue(new Error("Cannot observe storage"));
  const view = renderHook(() => useDrafts("account", "team", fieldSyncFormat));
  await waitFor(() => expect(view.result.current.status).toBe("unavailable"));
  expect(view.result.current.ready).toBe(true);
  read.mockRestore();
  const local = { value: { role: "member", administration: "none" }, baseline: 1 };
  act(() => view.result.current.update(() => ({ good: local })));
  await waitFor(async () =>
    expect(await readDraftStorage("account", "team")).toEqual({ good: local }),
  );
});
