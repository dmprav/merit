import { expect, it, vi } from "vite-plus/test";

import { requireMaintenanceDatabase, type Database } from "@merit/db";

import { reclaimApplicationFiles } from "./reclaim-files";

const queued = "files/11111111-1111-4111-8111-111111111111";
const retained = "files/22222222-2222-4222-8222-222222222222";
const orphan = "files/33333333-3333-4333-8333-333333333333";
const recent = "files/44444444-4444-4444-8444-444444444444";
const now = new Date("2026-12-01T00:00:00Z");
const old = new Date("2026-11-29T00:00:00Z");
const fresh = new Date("2026-11-30T12:00:00Z");

const database = (execute: ReturnType<typeof vi.fn>) => ({ execute }) as unknown as Database;

it("leaves the queue row when object deletion fails", async () => {
  const execute = vi
    .fn()
    .mockResolvedValueOnce({ rows: [{ filtered: false }] })
    .mockResolvedValueOnce({ rows: [{ object_key: queued }] });
  const maintenance = await requireMaintenanceDatabase(database(execute));
  execute.mockClear();
  const deleteObject = vi.fn(async () => {
    throw new Error("unavailable");
  });
  await expect(
    reclaimApplicationFiles(maintenance, {
      delete: deleteObject,
      list: async function* () {},
    }),
  ).rejects.toThrow("unavailable");
  expect(deleteObject).toHaveBeenCalledOnce();
  expect(execute).toHaveBeenCalledOnce();
});

it("deletes queued objects before their queue rows, and only day-old unreferenced files", async () => {
  const deleted: string[] = [];
  const responses = [
    { rows: [{ filtered: false }] },
    { rows: [{ object_key: queued }] },
    { rows: [] },
    { rows: [] },
    { rows: [{ object_key: retained }] },
  ];
  let calls = 0;
  const execute = vi.fn(async () => responses[calls++] ?? { rows: [] });
  await reclaimApplicationFiles(
    await requireMaintenanceDatabase(database(execute)),
    {
      delete: async (key) => {
        deleted.push(key);
      },
      async *list() {
        yield { key: retained, modifiedAt: old };
        yield { key: orphan, modifiedAt: old };
        yield { key: recent, modifiedAt: fresh };
        yield { key: "notes/readme", modifiedAt: old };
      },
    },
    now,
  );
  expect(deleted).toEqual([queued, orphan]);
  expect(calls).toBe(5);
});
