import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it } from "vite-plus/test";
import { z } from "zod";

import { createRecordDrafts } from "../index";

const records = createRecordDrafts("notes", {
  version: 1,
  schema: z.object({ text: z.string() }),
});

it("applies updates to the latest record at the given key", () => {
  const store = renderHook(() => records.useDraftStore());
  const { setDraft } = store.result.current.value;

  act(() => {
    setDraft("a", { text: "First" });
    setDraft("b", { text: "Separate" });
    setDraft("a", (latest) => ({ text: latest?.text + " edit" }));
  });

  expect(store.result.current.value.drafts).toEqual({
    a: { text: "First edit" },
    b: { text: "Separate" },
  });
});

it("identifies the missing workflow provider", () => {
  expect(() => renderHook(() => records.useRecordDrafts())).toThrow(
    "The notes drafts provider is required",
  );
});

it("forwards pristine so removing an untouched draft does not hold the page open", async () => {
  const store = renderHook(() => records.useDraftStore("pristine-scope"));
  await waitFor(() => expect(store.result.current.ready).toBe(true));
  act(() => store.result.current.value.setDraft("a", { text: "Seed" }, true));
  await waitFor(() => expect(store.result.current.status).toBe("saved"));

  act(() => store.result.current.value.setDraft("a", undefined, true));
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);

  expect(leaving.defaultPrevented).toBe(false);
});
