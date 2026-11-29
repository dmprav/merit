import { sessions } from "./sessions";
import { observeDrafts, readCurrentDrafts, restoreDrafts, writeDrafts } from "./storage";
import { DraftStore } from "./store";
import type { DraftFormat } from "./types";

export const createBrowserDraftSession = <T>(
  scope: string | undefined,
  kind: string,
  format: DraftFormat<T>,
) => {
  const readCurrent =
    scope && format.syncFields ? () => readCurrentDrafts(scope, kind, format) : undefined;
  const store = new DraftStore<T>(
    scope
      ? {
          readCurrent,
          restore: () => restoreDrafts(scope, kind, format),
          write: (epoch, changes) => writeDrafts(scope, kind, epoch, format, changes),
        }
      : undefined,
  );

  const mount = () => {
    const observation = readCurrent ? observeDrafts(readCurrent, store.observe) : undefined;
    const unregister = sessions.register(scope, kind, store);

    const beforeUnload = (event: BeforeUnloadEvent) => {
      const { status, drafts } = store.getSnapshot();
      if (
        status === "saving" ||
        status === "conflict" ||
        (status === "unavailable" && Object.values(drafts).some((value) => value !== undefined))
      ) {
        event.preventDefault();
      }
    };

    if (scope) {
      window.addEventListener("beforeunload", beforeUnload);
    }
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      observation?.unsubscribe();
      unregister();
    };
  };

  return {
    mount,
    subscribe: store.subscribe,
    getSnapshot: store.getSnapshot,
    getServerSnapshot: store.getServerSnapshot,
    update: store.update,
    resolveConflict: store.resolveConflict,
  };
};
