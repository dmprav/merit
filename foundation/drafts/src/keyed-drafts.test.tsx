import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { database } from "./database";
import { createKeyedDrafts } from "./index";

const schema = z.object({
  value: z.object({ text: z.string() }),
  baseline: z.object({ expectedRevision: z.number() }),
});
const { DraftContext, useDraftStore, useKeyedDrafts } = createKeyedDrafts("notes", schema);

const mount = () => renderHook(() => useDraftStore("account"));

it("keeps the baseline a draft began from unless asked to replace it", async () => {
  const store = mount();
  await waitFor(() => expect(store.result.current.ready).toBe(true));

  act(() => store.result.current.value.setDraft("a", { text: "one" }, { expectedRevision: 1 }));
  act(() => store.result.current.value.setDraft("a", { text: "two" }, { expectedRevision: 2 }));
  expect(store.result.current.value.drafts.a).toEqual({
    value: { text: "two" },
    baseline: { expectedRevision: 1 },
  });

  act(() =>
    store.result.current.value.setDraft("a", { text: "two" }, { expectedRevision: 2 }, true),
  );
  expect(store.result.current.value.drafts.a?.baseline).toEqual({ expectedRevision: 2 });

  act(() => store.result.current.value.setDraft("a", undefined, { expectedRevision: 2 }));
  expect(store.result.current.value.drafts.a).toBeUndefined();

  act(() => store.result.current.value.setDraft("b", { text: "x" }, { expectedRevision: 0 }));
  act(() => store.result.current.value.clearDrafts());
  expect(store.result.current.value.drafts).toEqual({});
});

it("reads the provided store and refuses to run without one", () => {
  expect(() => renderHook(() => useKeyedDrafts())).toThrow("The notes drafts provider is required");

  const store = mount();
  const read = renderHook(() => useKeyedDrafts(), {
    wrapper: ({ children }) => (
      <DraftContext value={store.result.current.value}>{children}</DraftContext>
    ),
  });
  expect(read.result.current.drafts).toEqual({});
});

it("keeps open editors in sync across concurrent edits to different fields", async () => {
  const fields = createKeyedDrafts(
    "allocation",
    z.object({
      value: z.object({ amount: z.string(), reasoning: z.string() }),
      baseline: z.object({ revision: z.number() }),
    }),
  );

  const open = () => renderHook(() => fields.useDraftStore("account"));

  const first = open();
  const second = open();
  await waitFor(() => expect(first.result.current.ready && second.result.current.ready).toBe(true));
  const original = { amount: "1000", reasoning: "Research" };
  const baseline = { revision: 1 };
  act(() => first.result.current.value.setDraft("a", original, baseline));
  await waitFor(() => expect(second.result.current.value.drafts.a?.value).toEqual(original));

  act(() => {
    first.result.current.value.setDraft("a", { ...original, amount: "2000" }, baseline);
    second.result.current.value.setDraft("a", { ...original, reasoning: "Training" }, baseline);
  });
  const expected = { value: { amount: "2000", reasoning: "Training" }, baseline };
  await waitFor(() => {
    expect(first.result.current.value.drafts.a).toEqual(expected);
    expect(second.result.current.value.drafts.a).toEqual(expected);
  });
  act(() => second.result.current.value.setDraft("a", undefined, baseline));
  await waitFor(() => expect(first.result.current.value.drafts.a).toBeUndefined());
});

it("retains edits made after a failed seed while another tab saves a different field", async () => {
  const notes = createKeyedDrafts(
    "shared-notes",
    z.object({
      value: z.object({ title: z.string(), text: z.string(), author: z.string() }),
      baseline: z.number(),
    }),
  );

  const open = () => renderHook(() => notes.useDraftStore("account"));

  const local = open();
  const other = open();
  await waitFor(() => expect(local.result.current.ready && other.result.current.ready).toBe(true));
  const seed = { title: "", text: "", author: "" };
  const blocked = vi.spyOn(database.drafts, "put").mockRejectedValue(new Error("Unavailable"));
  try {
    act(() => local.result.current.value.setDraft("a", seed, 1));
    await waitFor(() => expect(local.result.current.status).toBe("unavailable"));
    act(() => local.result.current.value.setDraft("a", { ...seed, title: "Memo" }, 1));
    await waitFor(() => expect(local.result.current.status).toBe("unavailable"));
  } finally {
    blocked.mockRestore();
  }
  act(() => other.result.current.value.setDraft("a", { ...seed, author: "Alex" }, 1));
  await waitFor(() => expect(other.result.current.status).toBe("saved"));
  act(() =>
    local.result.current.value.setDraft("a", { ...seed, title: "Memo", text: "Approved" }, 1),
  );
  const merged = { title: "Memo", text: "Approved", author: "Alex" };
  await waitFor(() => {
    expect(other.result.current.value.drafts.a?.value).toEqual(merged);
    expect(local.result.current.value.drafts.a?.value).toEqual(merged);
  });
});
