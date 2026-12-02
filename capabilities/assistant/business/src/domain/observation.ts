import { z } from "zod";

import type { Message } from "./state";
import type { AssistantReceipt } from "./tools";

export const observationAddress = z.strictObject({
  observation: z.union([z.number().int().nonnegative(), z.string().regex(/^E[1-9]\d*$/)]),
  occurrence: z.number().int().nonnegative().optional(),
  section: z.enum(["result", "evidence"]),
  cursor: z.number().int().nonnegative(),
});

export const observationTool = {
  name: "read_observation",
  description:
    "Read a saved tool result or its evidence keys by observation number or citation key (for example E1). For a citation with multiple original results, use nextOccurrence as occurrence and reset cursor to 0 for each result. Start at cursor 0 and follow nextCursor to page through its serialized JSON.",
  inputSchema: z.toJSONSchema(observationAddress),
  write: false,
};

export const unavailableObservation = (): AssistantReceipt => ({
  result: { status: "invalid_input" },
  citations: [],
  dependencies: [],
});

export const readObservation = (
  messages: Message[],
  input: Record<string, unknown>,
): AssistantReceipt => {
  const parsed = observationAddress.safeParse(input);
  if (!parsed.success) {
    return unavailableObservation();
  }
  const { observation: target, occurrence = 0 } = parsed.data;
  const matches =
    typeof target === "number"
      ? [target]
      : messages.flatMap((item, index) =>
          item.role === "tool" &&
          item.name !== observationTool.name &&
          item.citations.some(({ key }) => key === target)
            ? [index]
            : [],
        );
  const observation = matches[occurrence];
  const source = observation === undefined ? undefined : messages[observation];
  return observationPage(parsed.data, observation, source, occurrence + 1 < matches.length);
};

export const observationPage = (
  request: z.infer<typeof observationAddress>,
  observation: number | undefined,
  source: Message | undefined,
  hasNext: boolean,
): AssistantReceipt => {
  const { observation: target, occurrence = 0, cursor, section } = request;
  if (source?.role !== "tool" || source.name === observationTool.name) {
    return unavailableObservation();
  }
  const json = JSON.stringify(section === "result" ? source.result : source.citations);
  if (cursor >= json.length) {
    return unavailableObservation();
  }
  // Even escaped and embedded in a JSON tool message, this fits the per-result wire budget.
  const text = json.slice(cursor, cursor + 4096);
  const end = cursor + text.length;
  return {
    result: {
      status: "ok",
      observation,
      nextOccurrence: hasNext ? occurrence + 1 : null,
      section,
      cursor,
      text,
      nextCursor: end < json.length ? end : null,
      totalLength: json.length,
    },
    citations:
      typeof target === "string"
        ? source.citations.filter(({ key }) => key === target)
        : source.citations.slice(0, 1),
    dependencies: [],
  };
};
