import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { readDraftStorage } from "../testing";
import { database } from "./database";
import { useDrafts } from "./use-drafts";

const format = {
  version: 1,
  syncFields: true,
  schema: z.object({
    mixedBasis: z.literal(true).optional(),
    baseline: z.number(),
    value: z.object({ role: z.string(), administration: z.string() }),
  }),
};

it("does not bring back writing the person discarded while storage was unavailable", async () => {
  const editor = renderHook(() => useDrafts("account", "scout-access", format));
  await waitFor(() => expect(editor.result.current.ready).toBe(true));

  const seed = { baseline: 1, value: { role: "program_manager", administration: "none" } };
  const discarded = { baseline: 1, value: { role: "reviewer", administration: "none" } };
  act(() => editor.result.current.update(() => ({ member: seed })));
  act(() => editor.result.current.update(() => ({ member: discarded })));
  await waitFor(() => expect(editor.result.current.status).toBe("saved"));

  // Discard fails to reach storage; the writing is released in memory.
  const blocked = vi.spyOn(database.drafts, "put").mockRejectedValue(new Error("Unavailable"));
  try {
    act(() => editor.result.current.update(() => ({ member: undefined })));
    await waitFor(() => expect(editor.result.current.status).toBe("unavailable"));
  } finally {
    blocked.mockRestore();
  }
  expect(editor.result.current.drafts.member).toBeUndefined();

  // Storage recovers. The editor reopens from the server values and the person changes
  // a different field than the discarded one.
  act(() => editor.result.current.update(() => ({ member: seed })));
  act(() =>
    editor.result.current.update(() => ({
      member: { baseline: 1, value: { role: "program_manager", administration: "administrator" } },
    })),
  );
  await waitFor(() => expect(editor.result.current.status).toBe("saved"));

  const expected = { baseline: 1, value: { role: "program_manager", administration: "administrator" } };
  expect(editor.result.current.drafts.member).toEqual(expected);
  expect((await readDraftStorage("account", "scout-access")).member).toEqual(expected);
});
