// Drafts contain JSON values. Schema decoding can change the insertion order of object keys.
const orderedFields = (_key: string, value: unknown): unknown => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );
};

export const sameDraftValue = (left: unknown, right: unknown) =>
  left === right || JSON.stringify(left, orderedFields) === JSON.stringify(right, orderedFields);
