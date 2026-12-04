import { z } from "zod";

/** Public record identifier produced by the `merit_public_id()` database default. */
export const publicIdSchema = z.string().regex(/^[0-9a-hjkmnp-tv-z]{12}$/);

/** Read a public id from a plain id or a canonical title-and-id URL segment. */
export const publicIdFromRef = (ref: string) => {
  const id = ref.slice(ref.lastIndexOf("-") + 1);
  return publicIdSchema.safeParse(id).success ? id : null;
};
