import { expect, it, vi } from "vite-plus/test";

import { createQueryClient } from "@merit/query";

import { roundOptions, roundsOptions } from "../queries";
import { deleteRound, editRound } from "../server/preparation/preparation.functions";
import { workspacePreparationData } from "./workspace-data";

vi.mock("../server/preparation/preparation.functions", () => ({
  editRound: vi.fn(),
  deleteRound: vi.fn(),
}));

const workspaceSlug = "alder";
const publicId = "k7m2p9x4n6rt";

const preparationData = (client = createQueryClient()) =>
  workspacePreparationData(client, workspaceSlug, publicId, {
    revision: 3,
    managers: [],
    budgetHistory: [],
  });

it("sends the edit and its expected revision to the selected workspace round", async () => {
  const data = preparationData();
  const change = { section: "details" as const, purpose: "Support local activities." };
  vi.mocked(editRound).mockResolvedValue({ status: "ok", revision: 4 });
  await expect(data.save(change, 3)).resolves.toEqual({ status: "ok", revision: 4 });
  expect(editRound).toHaveBeenCalledWith({
    data: { workspaceSlug, publicId, expectedRevision: 3, change },
  });
});

it("removes the deleted round from the cache and invalidates grant work in its workspace", async () => {
  const client = createQueryClient();
  const data = preparationData(client);
  const roundKey = roundOptions(workspaceSlug, publicId).queryKey;
  const listKey = roundsOptions(workspaceSlug).queryKey;
  const otherListKey = roundsOptions("birch").queryKey;
  for (const key of [roundKey, listKey, otherListKey]) {
    client.setQueryData(key, { status: "not_found" });
  }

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
