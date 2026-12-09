import { expectTypeOf, it } from "vite-plus/test";

import type { Transaction } from "@merit/db";

import type { Dependencies } from "../src/server/dependencies";
import type { lockWorkspaceRow } from "../src/server/persistence/commands/locks";

it("requires an exclusive workspace lock to revoke membership review access", () => {
  type RevocationLock = Parameters<Dependencies["revokeReviewAccess"]>[0];

  type Workspace<Mode extends "share" | "update"> = NonNullable<
    Awaited<ReturnType<typeof lockWorkspaceRow<Mode>>>
  >;

  expectTypeOf<Workspace<"update">>().toMatchTypeOf<RevocationLock>();
  expectTypeOf<Workspace<"share">>().not.toMatchTypeOf<RevocationLock>();
  expectTypeOf<Transaction>().not.toMatchTypeOf<RevocationLock>();
});
