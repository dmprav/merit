import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import { Text } from "react-aria-components/Text";
import {
  UNSTABLE_Toast as AriaToast,
  UNSTABLE_ToastContent as AriaToastContent,
  UNSTABLE_ToastQueue as ToastQueue,
  UNSTABLE_ToastRegion as AriaToastRegion,
} from "react-aria-components/Toast";

import { ButtonBase } from "../../components/button/button-base";
import { IconBase, toneIcons } from "../../components/icon/icon-base";
import styles from "./toast.module.css";

/**
 * What showToast shows: `tone` (the same tones as Notice: success for a completed action, danger
 * for a failure, plus warning and neutral), `message` (one short sentence, such as "Recommendation
 * saved"), an optional `action` (one follow-up, such as Undo, Retry or Refresh, which also
 * dismisses the toast when pressed) and an optional `onDismiss` called when the person closes it.
 * The icon is the tone's shared icon, in the tone's color: success, warning or
 * danger, and muted for neutral.
 */
export type ToastMessage = {
  /** The same tones as Notice: success for a completed action, danger for a failure. */
  tone: "neutral" | "success" | "warning" | "danger";
  /** One short sentence, such as "Recommendation saved". */
  message: string;
  /** Called when the person dismisses the notification using its close button. */
  onDismiss?: () => void;
  /** One follow-up, such as Undo or Retry. Pressing it also dismisses the toast. */
  action?: { label: string; onPress: () => void };
};

const queue = new ToastQueue<ToastMessage>({ maxVisibleToasts: 3 });

/**
 * Report the outcome of something the person did when the screen does not already show it. A plain
 * success disappears after four seconds; a toast with an action, or any other tone, stays until the
 * person dismisses it or acts, so nobody has to catch a recovery in time. Keep failures of open
 * input beside that input instead, and a page that cannot load in its place. Call showToast({ tone,
 * message, action?, onDismiss? }); see ToastMessage.
 */
export const showToast = (toast: ToastMessage) =>
  queue.add(toast, {
    timeout: toast.tone === "success" && !toast.action ? 4000 : undefined,
  });

/**
 * Show a toast each time a controller reports a new event, such as a save counter, so the
 * controller stays free of presentation. Each event replaces the previous event's toast, so an
 * earlier Undo cannot outlive a later save. The event present at mount is not shown again, and a
 * null toast only clears the previous one. Actionable toasts leave with their owner. Call it as
 * useEventToast(eventId, toast).
 */
export const useEventToast = (eventId: string | number, toast: ToastMessage | null) => {
  const shown = useRef(eventId);
  const previous = useRef<{ key: string; actionable: boolean } | null>(null);

  useEffect(
    () => () => {
      if (previous.current?.actionable) {
        queue.close(previous.current.key);
      }
    },
    [],
  );

  useEffect(() => {
    if (eventId === shown.current) {
      return;
    }
    shown.current = eventId;
    if (previous.current) {
      queue.close(previous.current.key);
    }
    previous.current = toast && { key: showToast(toast), actionable: Boolean(toast.action) };
  });
};

/**
 * Keep a toast up while a condition lasts, such as a failed refresh with its Refresh action. It
 * appears when the toast becomes non-null and leaves when it becomes null again or its owner
 * unmounts. The person can also dismiss it. Use the optional identity in
 * `useToastWhile(toast, identity)` to announce a new revision of the same condition.
 */
export const useToastWhile = (toast: ToastMessage | null, identity?: string | number | null) => {
  const active = toast !== null;
  const action = useRef(toast?.action);
  useLayoutEffect(() => {
    action.current = toast?.action;
  }, [toast?.action]);
  const show = useEffectEvent(
    () =>
      toast &&
      showToast({
        ...toast,
        action: toast.action && { ...toast.action, onPress: () => action.current?.onPress() },
      }),
  );

  useEffect(() => {
    if (!active) {
      return;
    }
    const key = show();
    return () => {
      if (key) {
        queue.close(key);
      }
    };
  }, [active, identity]);
};

/**
 * A short notification that reports the outcome of something the person did when the screen does
 * not already show it. Render `Toasts` once at the document root: it is the page's single toast
 * region, a landmark named Notifications that F6 reaches. It centers over the page content, between
 * the application shell's sidebar and companion panel, and shows up to three toasts at a time.
 * Unmounting it discards its toasts. Show toasts with showToast.
 */
export const Toasts = () => {
  // Content mounted beside the region may show a toast before this effect runs, so only unmounting
  // clears the queue.
  useEffect(() => () => queue.clear(), []);

  return (
    <AriaToastRegion queue={queue} className={styles.region}>
      {({ toast }) => (
        <AriaToast toast={toast} className={styles.toast} data-tone={toast.content.tone}>
          <IconBase name={toneIcons[toast.content.tone]} className={styles.icon} />
          <AriaToastContent className={styles.content}>
            <Text slot="title">{toast.content.message}</Text>
          </AriaToastContent>
          {toast.content.action && (
            <ButtonBase
              variant="quiet"
              onPress={() => {
                queue.close(toast.key);
                toast.content.action?.onPress();
              }}
            >
              {toast.content.action.label}
            </ButtonBase>
          )}
          {toast.timeout === undefined && (
            // React Aria names the close slot in the reader's language.
            <ButtonBase slot="close" variant="quiet" iconOnly onPress={toast.content.onDismiss}>
              <IconBase name="close" />
            </ButtonBase>
          )}
        </AriaToast>
      )}
    </AriaToastRegion>
  );
};
