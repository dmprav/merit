import type { z } from "zod";

import type { Database, Transaction } from "@merit/db";
import type { Actor } from "@merit/identity";
import { readWorkspace } from "@merit/organizations/transactions";

type Run<Schema extends z.ZodType, Result> = (
  tx: Transaction,
  request: z.output<Schema>,
) => Promise<Result>;

type Input<Schema extends z.ZodType> = z.input<Schema> & { readonly workspaceSlug: string };

const notFound = () => ({ status: "not_found" }) as const;

/**
 * Runs a grantmaking read inside the workspace's read scope after parsing `input` with `schema`.
 * Invalid input yields `onInvalid`'s result. Each handler keeps its own access check: the
 * variants differ on purpose.
 */
export const grantReadOr = <Schema extends z.ZodType, Result, Invalid>(
  db: Database,
  actor: Actor,
  input: Input<Schema>,
  {
    schema,
    run,
    onInvalid,
  }: {
    schema: Schema;
    run: Run<Schema, Result>;
    onInvalid: (error: z.ZodError) => Invalid;
  },
) =>
  readWorkspace(db, actor.userId, input?.workspaceSlug, async (tx) => {
    const parsed = schema.safeParse(input);
    return parsed.success ? run(tx, parsed.data) : onInvalid(parsed.error);
  });

/**
 * Like `grantReadOr`, but invalid input yields `not_found` so a caller cannot probe which
 * workspaces or records exist.
 */
export const grantRead = <Schema extends z.ZodType, Result>(
  db: Database,
  actor: Actor,
  input: Input<Schema>,
  schema: Schema,
  run: Run<Schema, Result>,
) => grantReadOr(db, actor, input, { schema, run, onInvalid: notFound });
