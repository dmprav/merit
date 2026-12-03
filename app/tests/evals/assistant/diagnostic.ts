import { AssertionError } from "node:assert/strict";

import { DatabaseError } from "pg";
import { z } from "zod";

class TrialAssertionError extends AssertionError {}

export const assertTrial: (condition: unknown, message: string) => asserts condition = (
  condition,
  message,
) => {
  if (!condition) {
    throw new TrialAssertionError({ message });
  }
};

const errorTypes = [
  z.ZodError,
  AggregateError,
  AssertionError,
  EvalError,
  RangeError,
  ReferenceError,
  SyntaxError,
  TypeError,
  URIError,
  Error,
];

export const describeTrialFailure = (phase: string, reason: unknown) => {
  if (reason instanceof TrialAssertionError) {
    return reason.message;
  }
  if (reason instanceof DatabaseError) {
    const sqlState = reason.code && /^[0-9A-Z]{5}$/u.test(reason.code) ? ` (${reason.code})` : "";
    return `${phase}: PostgreSQL error${sqlState}.`;
  }
  const type = errorTypes.find((errorType) => reason instanceof errorType);
  return `${phase}: ${type?.name ?? "unknown error"}.`;
};
