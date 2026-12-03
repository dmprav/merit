import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it } from "vite-plus/test";
import { z } from "zod";

import { readDraftStorage } from "../testing";
import { database } from "./database";
import { useDrafts } from "./index";
import { restoreDrafts } from "./storage";

const fieldSyncFormat = {
  version: 1,
  syncFields: true,
  schema: z.object({
    mixedBasis: z.literal(true).optional(),
    baseline: z.number(),
    value: z.object({ role: z.string(), administration: z.string() }),
  }),
};

const seed = { value: { role: "member", administration: "none" }, baseline: 1 };
const edited = { ...seed, value: { ...seed.value, role: "reviewer" } };

it("clears an unreadable stored copy when a synchronized editor discards that draft", async () => {
  await restoreDrafts("account", "team", fieldSyncFormat);
  // A copy written before a schema change: the editor can never decode or show it.
  await database.drafts.put({
    scope: "account",
    kind: "team",
    key: "member",
    version: 1,
    value: { role: "member" },
    token: "former",
  });
  const view = renderHook(() => useDrafts("account", "team", fieldSyncFormat));
  await waitFor(() => expect(view.result.current.ready).toBe(true));

  act(() => view.result.current.update(() => ({ member: seed }), true));
  act(() => view.result.current.update(() => ({ member: edited })));
  // Save or Discard releases the draft.
  act(() => view.result.current.update(() => ({ member: undefined })));
  await waitFor(() => expect(view.result.current.status).not.toBe("saving"));

  expect(await database.drafts.get(["account", "team", "member"])).toMatchObject({
    value: undefined,
  });
  expect(view.result.current.status).toBe("saved");
  act(() => view.result.current.update(() => ({ other: seed })));
  await waitFor(async () =>
    expect(await readDraftStorage("account", "team")).toEqual({ other: seed }),
  );
  expect(view.result.current.status).toBe("saved");
});
