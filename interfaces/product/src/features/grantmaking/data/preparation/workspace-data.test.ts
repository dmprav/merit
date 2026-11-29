import { expect, it, vi } from "vite-plus/test";

import { createQueryClient } from "@merit/query";

import { roundOptions, roundsOptions } from "../queries";
import { deleteRound, editRound } from "../server/preparation/preparation.functions";
import { workspacePreparationData } from "./workspace-data";

vi.mock("../server/preparation/preparation.functions", () => ({
  editRound: vi.fn(),
  deleteRound: vi.fn(),
}));

it("sends edits and deletion to the selected workspace round and refreshes its grant work", async () => {
  const client = createQueryClient();
  const workspaceSlug = "alder";
  const publicId = "k7m2p9x4n6rt";
  const roundKey = roundOptions(workspaceSlug, publicId).queryKey;
  const listKey = roundsOptions(workspaceSlug).queryKey;
  const otherListKey = roundsOptions("birch").queryKey;
  for (const key of [roundKey, listKey, otherListKey]) {
    client.setQueryData(key, { status: "not_found" });
  }
  const data = workspacePreparationData(client, workspaceSlug, publicId, {
    revision: 3,
    managers: [],
    budgetHistory: [],
  });
  const change = { section: "details" as const, purpose: "Support local activities." };
  vi.mocked(editRound).mockResolvedValue({ status: "ok", revision: 4 });
  await expect(data.save(change, 3)).resolves.toEqual({ status: "ok", revision: 4 });
  expect(editRound).toHaveBeenCalledWith({
    data: { workspaceSlug, publicId, expectedRevision: 3, change },
  });

  vi.mocked(deleteRound).mockResolvedValue({ status: "ok" });
  await expect(data.delete(4)).resolves.toEqual({ status: "ok" });
  expect(deleteRound).toHaveBeenCalledWith({
    data: { workspaceSlug, publicId, expectedRevision: 4 },
  });
  expect(client.getQueryState(roundKey)).toBeUndefined();
  expect(client.getQueryState(listKey)?.isInvalidated).toBe(true);
  expect(client.getQueryState(otherListKey)?.isInvalidated).toBe(false);
  client.clear();
});
