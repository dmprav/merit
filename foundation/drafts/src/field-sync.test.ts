import { expect, it } from "vite-plus/test";
import { z } from "zod";

import { mergeDraftFields } from "./field-sync";
import { database } from "./indexed-db/database";
import { restoreDrafts, writeDrafts } from "./indexed-db/storage";

const format = {
  version: 1,
  syncFields: true,
  schema: z.object({
    mixedBasis: z.literal(true).optional(),
    baseline: z.number(),
    value: z.object({ text: z.string(), optional: z.string().optional() }),
  }),
};
const original = { baseline: 1, value: { text: "old" } };
const edited = { baseline: 1, value: { text: "mine" } };

it("applies edits to the reviewed baseline, even when a different tab reaffirmed its copy", () => {
  const reaffirmed = { baseline: 2, value: { text: "other", optional: "added" } };
  expect(mergeDraftFields(original, edited, reaffirmed).value).toEqual({
    baseline: 1,
    value: { text: "mine", optional: "added" },
  });
  expect(mergeDraftFields(original, { ...edited, baseline: 2 }, reaffirmed).value).toEqual({
    ...edited,
    baseline: 2,
  });
  expect(
    mergeDraftFields(reaffirmed, { ...reaffirmed, value: { text: "other" } }, reaffirmed).value,
  ).toEqual({
    baseline: 2,
    value: { text: "other" },
  });
});

it("does not recreate a discarded draft or replace data written in an incompatible format", async () => {
  const { epoch } = await restoreDrafts("me", "notes", format);

  const write = async (
    value: typeof original | undefined,
    previous?: typeof original,
    token?: string,
  ) => writeDrafts("me", "notes", epoch, format, [{ key: "note", previous, value, token }]);

  const seed = await write(original);
  if (seed.status !== "saved") {
    throw new Error("Failed to seed draft");
  }
  const firstToken = seed.tokens.get("note");
  await write(undefined, original, firstToken);
  await write(edited, original, firstToken);
  expect((await restoreDrafts("me", "notes", format)).drafts).toEqual({});

  await database.drafts.update(["me", "notes", "note"], { version: 2, value: original });
  await expect(write(edited, original, firstToken)).resolves.toMatchObject({
    status: "saved",
    incompatible: new Set(["note"]),
    tokens: new Map(),
  });
  expect((await database.drafts.get(["me", "notes", "note"]))?.version).toBe(2);
});

it("keeps a concurrent edit in the same draft lifetime after a first-write retry", async () => {
  const { epoch } = await restoreDrafts("me", "notes", format);
  // The retried first write compares tokens because it has no reliable prior value.
  await writeDrafts("me", "notes", epoch, format, [{ key: "note", value: original }]);
  await writeDrafts("me", "notes", epoch, format, [
    { key: "note", value: edited, previous: original },
  ]);
  expect((await restoreDrafts("me", "notes", format)).drafts.note).toEqual(edited);
});

const start = async () => {
  const { epoch } = await restoreDrafts("me", "notes", format);

  const write = async (
    value: typeof original | undefined,
    previous?: typeof original,
    token?: string,
  ) => {
    const result = await writeDrafts("me", "notes", epoch, format, [
      { key: "note", value, previous, token },
    ]);
    if (result.status !== "saved") {
      throw new Error("Expected draft write");
    }
    return result.tokens.get("note");
  };

  const read = async () => (await restoreDrafts("me", "notes", format)).drafts.note;

  return { write, read };
};

it("preserves writing added by a peer while the submitted fields were being saved", async () => {
  const { write, read } = await start();
  const seed = await write(original);
  const peer = { baseline: 1, value: { text: "old", optional: "peer's note" } };
  await write(peer, original, seed);
  const merged = await write(edited, original, seed);
  await write(undefined, edited, merged);
  expect(await read()).toEqual({ baseline: 1, value: { text: "mine", optional: "peer's note" } });
});

it("rejects delayed edits to a closed draft after a new draft for the same record opens", async () => {
  const { write, read } = await start();
  const old = await write(original);
  const tombstone = await write(undefined, original, old);
  const fresh = { ...original, value: { text: "fresh" } };
  await write(fresh, undefined, tombstone);
  await write(edited, original, old);
  expect(await read()).toEqual(fresh);
});

it("retains the stale basis on both sides of a race until the combined writing is reviewed", async () => {
  const { write, read } = await start();
  const old = await write(original);
  const reaffirmed = { ...original, baseline: 2 };
  const current = await write(reaffirmed, original, old);
  await write(edited, original, old);
  const otherField = { ...reaffirmed, value: { ...reaffirmed.value, optional: "another edit" } };
  const mixed = await write(otherField, reaffirmed, current);
  const expectMixed = { baseline: 1, value: { text: "mine", optional: "another edit" } };
  const reviewed = { ...expectMixed, mixedBasis: true };
  expect(await read()).toEqual(reviewed);
  await write({ ...expectMixed, baseline: 2 }, reviewed, mixed);
  expect(await read()).toEqual({ ...expectMixed, baseline: 2 });
});

it("clears a restored draft when its stored property order differs from its decoded form", async () => {
  const { write, read } = await start();
  const saved = await write({ value: original.value, baseline: original.baseline });
  await write(undefined, original, saved);
  expect(await read()).toBeUndefined();
});

it("requires review when a current edit meets stored writing from an older basis", async () => {
  const { write, read } = await start();
  const token = await write(edited);
  const current = { ...original, baseline: 2 };
  const latest = { ...current, value: { ...current.value, optional: "current edit" } };
  const mixed = await write(latest, current, token);
  const merged = await read();
  expect(merged).toEqual({
    baseline: 2,
    mixedBasis: true,
    value: { text: "mine", optional: "current edit" },
  });
  await write({ ...latest, value: merged!.value }, merged, mixed);
  expect(await read()).toEqual({ ...latest, value: merged!.value });
});
