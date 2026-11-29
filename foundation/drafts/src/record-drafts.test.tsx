import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vite-plus/test";
import { z } from "zod";

import { createRecordDrafts } from "./index";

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
