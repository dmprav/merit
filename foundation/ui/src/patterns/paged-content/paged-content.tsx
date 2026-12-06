import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/button/button";
import { LoadingIconBase } from "../../components/icon/loading-icon-base";
import { Notice } from "../../components/notice/notice";
import { useToastWhile } from "../toast/toast";
import styles from "./paged-content.module.css";

/**
 * Initial retries lose their error flag before they have data; keep recovery visible until settled.
 * Call it as useCollectionRecovery(failed, fetching).
 */
export const useCollectionRecovery = (failed: boolean, fetching: boolean) => {
  const [previouslyFailed, setPreviouslyFailed] = useState(failed);
  if (failed !== previouslyFailed && (failed || !fetching)) {
    setPreviouslyFailed(failed);
  }
  return failed || (previouslyFailed && fetching);
};

/** A dismissal lasts until the next retry settles: if that retry failed, recovery is offered again. */
const useDismissedUntilSettled = (isPending: boolean) => {
  const [dismissed, setDismissed] = useState(false);
  const [wasPending, setWasPending] = useState(isPending);
  if (isPending !== wasPending) {
    setWasPending(isPending);
    setDismissed(dismissed && isPending);
  }
  return [dismissed, setDismissed] as const;
};

/**
 * Recovers a collection read. While earlier entries stay on screen, a failed page is a toast with
 * Retry, the entries remain usable. A retry in progress is a quiet status line, never a failure:
 * the request is working again. Close keeps the toast away until the next retry; a retry that fails
 * raises it again. When nothing could be shown, place it beside the page controls so recovery stays
 * where the request started. It is the same recovery as PagedContent's, on its own: `message`,
 * `retryLabel`, `onRetry`, `isPending` and `showsEntries`.
 */
export const CollectionRecovery = ({
  message,
  retryLabel,
  onRetry,
  isPending = false,
  showsEntries = false,
}: {
  message: string;
  retryLabel: string;
  onRetry?: () => unknown;
  isPending?: boolean;
  showsEntries?: boolean;
}) => {
  const [dismissed, setDismissed] = useDismissedUntilSettled(isPending);
  useToastWhile(
    showsEntries && !isPending && !dismissed
      ? {
          tone: "danger",
          message,
          onDismiss: () => setDismissed(true),
          action: onRetry && {
            label: retryLabel,
            onPress: () => {
              setDismissed(true);
              void onRetry();
            },
          },
        }
      : null,
  );

  if (showsEntries) {
    if (isPending) {
      return (
        <p role="status" className={styles.pending}>
          <LoadingIconBase />
          {message}
        </p>
      );
    }
    return dismissed && onRetry ? (
      <Button variant="quiet" alignment="start" onPress={() => void onRetry()}>
        {retryLabel}
      </Button>
    ) : null;
  }

  return (
    <div className={styles.recovery}>
      <Notice
        // The pressed Retry keeps focus while it works; the notice turns neutral meanwhile.
        tone={isPending ? "neutral" : "danger"}
        role={isPending ? "status" : "alert"}
        actions={
          onRetry && (
            <Button variant="quiet" isPending={isPending} onPress={() => void onRetry()}>
              {retryLabel}
            </Button>
          )
        }
      >
        {message}
      </Notice>
    </div>
  );
};

/**
 * The controller state a feature passes through to PagedContent: `entries` plus the optional flags
 * loaded, denied, pending, fetching, failed and hasMore, and the `more` and `retry` callbacks.
 * PagedContent<T> is typed by it.
 */
export type PagedContentState<T> = {
  entries: T[];
  loaded?: boolean;
  denied?: boolean;
  pending?: boolean;
  fetching?: boolean;
  failed?: boolean;
  hasMore?: boolean;
  more?: () => unknown;
  retry?: () => unknown;
};

type Props<T> = PagedContentState<T> & {
  /** Override history copy when paging another collection. */
  labels?: Partial<Record<"loading" | "failed" | "unavailable" | "more" | "retry", string>>;
  children: (entries: T[], hasMore: boolean) => ReactNode;
};

/**
 * A paged collection, such as an application's history, that renders loaded entries and owns their
 * loading, failure, denial and "load more" states; static examples and authorized remote pages
 * share the same presentation. Supply `entries` and a render function as `children(entries,
 * hasMore)`; the feature draws the entries, for example with a Timeline. With no remote flags
 * (`loaded` defaults to true) it renders the entries directly, with no status line or buttons.
 * `pending` before the first page shows a status line such as "Loading history…". `hasMore` with
 * `more` adds a quiet "Load older entries" button below the page, and `fetching` marks it pending.
 * `failed` with `retry`: when earlier entries are on screen they stay usable and a danger toast
 * offers "Try again" (render Toasts once at the root), and after the toast is dismissed a quiet
 * "Try again" stays in place; when nothing could be shown, recovery is a danger Notice with a "Try
 * again" button beside the page controls. A retry in progress (`failed` then `fetching`) shows as a
 * status line until it settles; announce completion from the caller. `denied` hides the entries and
 * every control behind a neutral Notice such as "This history is no longer available.". `labels`
 * overrides the history copy (loading, failed, unavailable, more, retry) when paging another
 * collection.
 */
export const PagedContent = <T,>({
  entries,
  loaded = true,
  denied = false,
  pending = false,
  fetching = false,
  failed = false,
  hasMore = false,
  more,
  retry,
  children,
  labels = {},
}: Props<T>) => {
  const { t } = useTranslation("common");
  const recovering = useCollectionRecovery(failed, fetching);
  const {
    loading = t("pagedLoading"),
    unavailable = t("pagedUnavailable"),
    failed: failureMessage = t("pagedFailed"),
    retry: retryLabel = t("pagedRetry"),
    more: moreLabel = t("pagedMore"),
  } = labels;
  if (denied) {
    return <Notice tone="neutral">{unavailable}</Notice>;
  }
  return (
    <>
      {pending && !recovering && <p role="status">{loading}</p>}
      {loaded && children(entries, hasMore)}
      {recovering && (
        <CollectionRecovery
          message={fetching ? loading : failureMessage}
          retryLabel={retryLabel}
          isPending={fetching}
          onRetry={retry}
          showsEntries={loaded && entries.length > 0}
        />
      )}
      {hasMore && !recovering && (
        <Button
          variant="quiet"
          alignment="start"
          isPending={fetching}
          onPress={() => void more?.()}
        >
          {moreLabel}
        </Button>
      )}
    </>
  );
};
