import { sameDraftValue } from "./same-draft-value";

export const changedDraftFields = (previous: unknown, next: unknown) => {
  if (!isEnvelope(previous) || !isEnvelope(next)) {
    return [];
  }
  const keys = new Set([...Object.keys(previous.value), ...Object.keys(next.value)]);
  return [...keys].filter((key) => !sameDraftValue(previous.value[key], next.value[key]));
};

/** Apply just the edited form fields, preserving the stored baseline unless explicitly replaced. */
export const mergeDraftFields = (
  previous: unknown,
  next: unknown,
  stored: unknown,
  mixedBasis = false,
  editedFields?: Set<string>,
) => {
  if (!isEnvelope(previous)) {
    // Opening an editor seeds a clean draft. A competing seed must retain the existing writing.
    return { value: stored, mixedBasis };
  }
  if (!isEnvelope(next) || !isEnvelope(stored)) {
    throw new Error("A synchronized draft needs an object of editable values");
  }

  const { value: _before, ...originalBaseline } = previous;
  const { value: edited, ...nextBaseline } = next;
  // A deliberate server rebase applies to the exact writing the user reaffirmed.
  if (!sameDraftValue(originalBaseline, nextBaseline)) {
    return { value: next, mixedBasis: false };
  }
  const fields = { ...stored.value };
  for (const key of editedFields ?? changedDraftFields(previous, next)) {
    if (Object.hasOwn(edited, key)) {
      fields[key] = edited[key];
    } else {
      delete fields[key];
    }
  }
  // Carry the basis on which these edits were made. A racing rebase in a different tab
  // cannot turn this edit into an affirmation of evidence this author has not seen.
  const { value: _storedFields, ...storedBaseline } = stored;
  return {
    value: { ...(mixedBasis ? storedBaseline : nextBaseline), value: fields },
    mixedBasis:
      mixedBasis || Boolean(next.mixedBasis) || !sameDraftValue(storedBaseline, nextBaseline),
  };
};

const isEnvelope = (item: unknown): item is { value: Record<string, unknown>; mixedBasis?: true } =>
  typeof item === "object" &&
  item !== null &&
  "value" in item &&
  typeof item.value === "object" &&
  item.value !== null &&
  !Array.isArray(item.value);
