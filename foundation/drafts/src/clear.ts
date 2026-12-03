import { useEffect, useRef } from "react";

import { deleteDraftDatabase } from "./indexed-db/database";
import {
  clearStoredDrafts,
  retainStoredDrafts,
  scopeBelongsToPrincipal,
} from "./indexed-db/storage";
import { sessions } from "./sessions";

const commitCleanup = async (
  operation: () => Promise<void>,
  stillCurrent: () => boolean = () => true,
) => {
  try {
    await operation();
    return true;
  } catch {
    // A blocked transaction can leave another account's writing on disk. Deleting the
    // database removes every local draft, including the current account. A retention
    // that lost its principal must not take that path.
    if (!stillCurrent()) {
      return false;
    }
    try {
      await deleteDraftDatabase();
      return true;
    } catch {
      return false;
    }
  }
};

/** Await before navigating after sign-out/account changes or demo reset. */
export const clearDrafts = async (scope?: string): Promise<boolean> => {
  await sessions.invalidate(scope);
  return commitCleanup(() => clearStoredDrafts(scope));
};

/**
 * Keep one account's drafts, including its demo workspaces, and delete every other scope.
 * Call when a shell first learns the principal, including a cold load.
 * A caller that has been superseded must make `stillCurrent` return false before the delete.
 */
export const retainDraftScopes = async (
  userId: string,
  stillCurrent: () => boolean = () => true,
): Promise<boolean> => {
  await sessions.invalidateWhere(
    (scope) => scope !== undefined && !scopeBelongsToPrincipal(scope, userId),
  );
  if (!stillCurrent()) {
    return false;
  }
  return commitCleanup(() => retainStoredDrafts(userId, stillCurrent), stillCurrent);
};

/** Drop other accounts' drafts once the signed-in or guest principal is known. */
export const useRetainDraftPrincipal = (userId: string | undefined) => {
  const retained = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!userId || retained.current === userId) {
      return;
    }
    let active = true;
    void retainDraftScopes(userId, () => active).then((cleared) => {
      if (active && cleared) {
        retained.current = userId;
      }
    });
    return () => {
      active = false;
      retained.current = undefined;
    };
  }, [userId]);
};
