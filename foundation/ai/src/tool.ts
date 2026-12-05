import { z } from "zod";

import {
  recordSafeError,
  setSpanAttributes,
  withSpan,
  type Span,
  type TelemetryAttributes,
} from "@merit/telemetry";
import { reportError } from "@merit/telemetry/errors";

const unavailableErrorSchema = z.object({
  status: z.literal("unavailable"),
  message: z.string(),
  diagnosticId: z.uuid(),
});

const unavailableError = (diagnosticId: string) =>
  unavailableErrorSchema.parse({
    status: "unavailable",
    message: "The operation could not complete. Read the current state before retrying a write.",
    diagnosticId,
  });

const runRegisteredTool = async <I, R extends { status: string }>(
  span: Span,
  name: string,
  input: I,
  resultSchema: z.ZodType<R>,
  operation: (input: I) => Promise<unknown>,
) => {
  let result: unknown;
  try {
    result = await operation(input);
  } catch (error) {
    const diagnosticId = crypto.randomUUID();
    recordSafeError(span, error);
    setSpanAttributes(span, {
      "merit.outcome": "unavailable",
      "merit.diagnostic_id": diagnosticId,
    });
    reportError(error, {
      surface: "server",
      operation: `tool.${name}.operation`,
      tags: { diagnosticId },
    });
    return unavailableError(diagnosticId);
  }

  const parsedResult = resultSchema.safeParse(result);
  if (!parsedResult.success) {
    const diagnosticId = crypto.randomUUID();
    setSpanAttributes(span, {
      "merit.outcome": "unavailable",
      "merit.diagnostic_id": diagnosticId,
    });
    reportError(parsedResult.error, {
      surface: "server",
      operation: `tool.${name}.response`,
      tags: { diagnosticId },
    });
    return unavailableError(diagnosticId);
  }

  span.setAttribute("merit.outcome", parsedResult.data.status);
  return parsedResult.data;
};

type ToolContract<
  I,
  O extends z.ZodType<{ status: "ok" }>,
  E extends z.ZodType<{ status: string }>,
> = {
  description: string;
  inputSchema: z.ZodType<I>;
  outputSchema: O;
  errorSchema: E;
};

export const defineActorTool = <
  Name extends string,
  I,
  O extends z.ZodType<{ status: "ok" }>,
  E extends z.ZodType<{ status: string }>,
>(
  name: Name,
  contract: ToolContract<I, O, E>,
  operation: (input: I) => Promise<NoInfer<z.output<O> | z.output<E>>>,
) => {
  const { description, inputSchema, errorSchema, outputSchema: successSchema } = contract;
  const outputSchema: z.ZodType<
    z.output<O> | z.output<E> | z.output<typeof unavailableErrorSchema>
  > = z.union([successSchema, unavailableErrorSchema, errorSchema]);

  return {
    name,
    description,
    inputSchema,
    successSchema,
    executeParsed: (input: I, attributes?: TelemetryAttributes) =>
      withSpan(
        `tool.${name}`,
        (span) => runRegisteredTool(span, name, input, outputSchema, operation),
        {
          attributes: { ...attributes, "merit.tool.name": name },
        },
      ),
  };
};
