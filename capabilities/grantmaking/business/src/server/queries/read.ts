import type { z } from "zod";

import type { Actor } from "@merit/auth";
import type { Database, Transaction } from "@merit/db";
import { readWorkspace } from "@merit/organizations/transactions";

type Run<Schema extends z.ZodType, Result> = (
  tx: Transaction,
  request: z.output<Schema>,
) => Promise<Result>;

type Input<Schema extends z.ZodType> = z.input<Schema> & { readonly workspaceSlug: string };

/**
 * Runs a grantmaking read inside the workspace's read scope after parsing `input` with `schema`.
 * Invalid input yields `not_found` (or `onInvalid`'s result) so a caller cannot probe which
 * workspaces exist. Each handler keeps its own access check: the variants differ on purpose.
 */

export function grantRead<Schema extends z.ZodType, Result>(
  db: Database,
  actor: Actor,
  input: Input<Schema>,
  schema: Schema,
  run: Run<Schema, Result>,
): Promise<Result | { readonly status: "not_found" }>;

export function grantRead<Schema extends z.ZodType, Result, Invalid>(
  db: Database,
  actor: Actor,
  input: Input<Schema>,
  schema: Schema,
  run: Run<Schema, Result>,
  onInvalid: (error: z.ZodError) => Invalid,
): Promise<Result | Invalid>;

export function grantRead<Schema extends z.ZodType, Result, Invalid>(
  db: Database,
  actor: Actor,
  input: Input<Schema>,
  schema: Schema,
  run: Run<Schema, Result>,
  onInvalid?: (error: z.ZodError) => Invalid,
) {
  return readWorkspace(db, actor.userId, input?.workspaceSlug, async (tx) => {
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      return onInvalid ? onInvalid(parsed.error) : ({ status: "not_found" } as const);
    }
    return run(tx, parsed.data);
  });
}
