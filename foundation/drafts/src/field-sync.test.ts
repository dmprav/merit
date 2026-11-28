import { expect, it } from "vite-plus/test";
import { z } from "zod";

import { database } from "./database";
import { mergeDraftFields } from "./field-sync";
import { restoreDrafts, writeDrafts } from "./storage";

const format = {
  version: 1,
  syncFields: true,
  schema: z.object({
    baseline: z.number(),
    value: z.object({ text: z.string(), optional: z.string().optional() }),
  }),
};
const original = { baseline: 1, value: { text: "old" } };
const edited = { baseline: 1, value: { text: "mine" } };

it("applies edits to the reviewed baseline, even when a different tab reaffirmed its copy", () => {
  const reaffirmed = { baseline: 2, value: { text: "other", optional: "added" } };
  expect(mergeDraftFields(original, edited, reaffirmed)).toEqual({
    baseline: 1,
    value: { text: "mine", optional: "added" },
  });
  expect(mergeDraftFields(original, { ...edited, baseline: 2 }, reaffirmed)).toEqual({
    ...edited,
    baseline: 2,
  });
  expect(
    mergeDraftFields(reaffirmed, { ...reaffirmed, value: { text: "other" } }, reaffirmed),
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
  await expect(write(edited, original, firstToken)).rejects.toThrow("Unsupported draft format");
  expect((await database.drafts.get(["me", "notes", "note"]))?.version).toBe(2);
});
