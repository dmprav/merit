/** Apply just the edited form fields, preserving the stored baseline unless explicitly replaced. */
export const mergeDraftFields = (previous: unknown, next: unknown, stored: unknown) => {
  if (!isEnvelope(previous)) {
    // Opening an editor seeds a clean draft. A competing seed must retain the existing writing.
    return stored;
  }
  if (!isEnvelope(next) || !isEnvelope(stored)) {
    throw new Error("A synchronized draft needs an object of editable values");
  }

  const { value: before, ...originalBaseline } = previous;
  const { value: edited, ...nextBaseline } = next;
  // A deliberate server rebase applies to the exact writing the user reaffirmed.
  if (JSON.stringify(originalBaseline) !== JSON.stringify(nextBaseline)) {
    return next;
  }
  const fields = { ...stored.value };
  for (const key of new Set([...Object.keys(before), ...Object.keys(edited)])) {
    if (JSON.stringify(before[key]) !== JSON.stringify(edited[key])) {
      if (Object.hasOwn(edited, key)) {
        fields[key] = edited[key];
      } else {
        delete fields[key];
      }
    }
  }
  // Carry the basis on which these edits were made. A racing rebase in a different tab
  // cannot turn this edit into an affirmation of evidence this author has not seen.
  return { ...nextBaseline, value: fields };
};

const isEnvelope = (item: unknown): item is { value: Record<string, unknown> } =>
  typeof item === "object" &&
  item !== null &&
  "value" in item &&
  typeof item.value === "object" &&
  item.value !== null &&
  !Array.isArray(item.value);
