import { expect, it } from "vite-plus/test";

import { publicIdFromRef, publicIdSchema } from "../src/index";

const publicId = "b8q3w5j7c2df";

it.each([publicId, "0123456789ab", "z".repeat(12)])("accepts a canonical public ID %s", (value) => {
  expect(publicIdSchema.parse(value)).toBe(value);
});

it.each([
  "b8q3w5j7c2d",
  "b8q3w5j7c2dfa",
  "b8q3w5j7c2di",
  "b8q3w5j7c2dl",
  "b8q3w5j7c2do",
  "b8q3w5j7c2du",
  "B8Q3W5J7C2DF",
  ` ${publicId}`,
])("rejects a noncanonical public ID %j", (value) => {
  expect(publicIdSchema.safeParse(value).success).toBe(false);
});

it.each([publicId, `workshop-saturdays-${publicId}`])(
  "reads the public ID from %s",
  (reference) => {
    expect(publicIdFromRef(reference)).toBe(publicId);
  },
);

it.each(["", "workshop-saturdays-not-an-id", `${publicId}-other`])(
  "rejects a reference without a valid ID suffix %j",
  (reference) => {
    expect(publicIdFromRef(reference)).toBeNull();
  },
);
