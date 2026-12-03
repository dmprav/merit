import type { DraftFormat } from "../types";

export const decodeDraft = <T>(
  payload: { version: number; value?: unknown; mixedBasis?: boolean },
  format: DraftFormat<T>,
): T => {
  if (payload.version !== format.version) {
    throw new Error("Unsupported draft format");
  }
  const value = payload.value;
  // An editor must see when its fields were merged across evidence revisions.
  return format.schema.parse(
    payload.mixedBasis && typeof value === "object" && value !== null && !Array.isArray(value)
      ? { ...value, mixedBasis: true }
      : value,
  );
};
