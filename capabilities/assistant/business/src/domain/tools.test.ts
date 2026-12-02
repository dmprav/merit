import { expect, it } from "vite-plus/test";

import { executionReceipt, type AssistantReceipt } from "./tools";

it.each(["stale", "conflict"])(
  "refreshes an approved preview after %s, preserving its receipt",
  (status) => {
    const observed: AssistantReceipt = {
      result: { status, currentRevision: 3 },
      dependencies: [{ kind: "grants" }],
      citations: [{ kind: "application", recordId: "A", version: "3", label: "Garden" }],
    };
    expect(executionReceipt(observed)).toEqual({
      ...observed,
      kind: "stale",
      result: { status: "stale", currentRevision: 3 },
    });
  },
);
