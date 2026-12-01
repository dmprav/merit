import type { Message } from "./state";

const encoder = new TextEncoder();

const encodedSize = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;

const compact = (item: Extract<Message, { role: "tool" }>, observation: number) => ({
  ...item,
  input: encodedSize(item.input) <= 2048 ? item.input : { omitted: true },
  result: {
    status: item.result.status,
    phase: item.result.phase,
    delivery: item.result.delivery,
    detailsOmitted: true,
    observation,
    evidenceKeys: item.citations.slice(0, 16).map(({ key }) => key),
  },
  citations: [],
});

/** Select evidence within the encoded provider request's history budget. */
export const selectModelHistory = <T>(
  messages: Message[],
  encode: (item: Message, index: number) => T[],
) => {
  const selected = new Map<number, T[]>();
  let remaining = 160 * 1024;
  let shortened = false;

  const add = (index: number) => {
    const item = messages[index];
    if (!item || selected.has(index)) {
      return;
    }
    let entries = encode(item, index);
    let size = encodedSize(entries);
    if (item.role === "tool" && size > Math.min(remaining, 32 * 1024)) {
      entries = encode(compact(item, index), index);
      size = encodedSize(entries);
      shortened = true;
    }
    if (size <= remaining) {
      selected.set(index, entries);
      remaining -= size;
    }
  };

  add(messages.findLastIndex((item) => item.role === "user"));
  add(messages.length - 1);
  // Retain recent committed outcomes even when a large evidence read follows them.
  let outcomes = 0;
  for (let index = messages.length - 1; index >= 0 && outcomes < 8; index--) {
    const item = messages[index];
    if (
      item?.role === "tool" &&
      (item.result.phase === "execution" || item.result.delivery !== undefined)
    ) {
      add(index);
      outcomes++;
    }
  }
  for (let index = messages.length - 1; index >= Math.max(0, messages.length - 128); index--) {
    add(index);
  }
  const result = [...selected.entries()]
    .sort(([a], [b]) => a - b)
    .flatMap(([, entries]) => entries);
  return { entries: result, shortened: shortened || selected.size !== messages.length };
};
