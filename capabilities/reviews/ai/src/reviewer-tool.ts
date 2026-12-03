import type { z } from "zod";

import { defineActorTool } from "@merit/ai";

import type { reviewerErrorSchema } from "./assignments";

// The Assistant keeps disclosure and delivery metadata until it builds the receipt.
// Public workspace tools project their results with the public schema.
export const defineReviewerTool = <
  Name extends string,
  Input,
  Public extends { status: "ok" },
  Internal extends Public,
>(
  name: Name,
  contract: {
    inputSchema: z.ZodType<Input>;
    outputSchema: z.ZodType<Public>;
    errorSchema: typeof reviewerErrorSchema;
    description: string;
  },
  assistantSchema: z.ZodType<Internal>,
  operation: (input: Input) => Promise<NoInfer<Internal> | z.output<typeof reviewerErrorSchema>>,
) => ({
  ...defineActorTool(name, contract, operation),
  forAssistant: () =>
    defineActorTool(name, { ...contract, outputSchema: assistantSchema }, operation),
});
