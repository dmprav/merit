import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import {
  FrameBody,
  FrameFooter,
  FrameHeader,
  FrameOutlineContext,
  frameRoot,
} from "../../components/dialog/frame";
import framedStyles from "../../components/dialog/framed-dialog.module.css";
import { ModalFrame } from "../../components/dialog/modal-frame";
import { pushQuery, useMediaQuery } from "../../foundations/viewport";
import styles from "./companion-panel.module.css";
import { companionWidthLimits, clampWidth, ResizeSeparator } from "./companion-resize";

export type ApplicationCompanion = {
  /** Names the panel and is its visible title. */
  label: string;
  isOpen: boolean;
  onClose: () => void;
  closeLabel: string;
  /** Names the separator that resizes the panel. */
  resizeLabel: string;
  /** The width when the panel first appears, from 400 to 560 pixels, 448 by default. The shell does not save it. */
  width?: number;
  /** Receives each width the person commits by resizing. */
  onWidthChange?: (width: number) => void;
  /** Utilities that stay beside the title when the person scrolls. */
  headerActions?: ReactNode;
  /**
   * Content is mounted only while the panel is open, and again when the screen crosses 1400 pixels,
   * so keep its state with the caller. Focus moves to an element with `autoFocus`, else to the panel.
   */
  children: ReactNode;
  /**
   * Stays below the scrolling content, in view however far it scrolls, such as the box a person
   * asks in. It mounts and remounts with the content.
   */
  footer?: ReactNode;
};

const restoreFocus = (opener: Element | null) => {
  const target =
    opener instanceof HTMLElement && opener !== document.body && opener.isConnected
      ? opener
      : document.getElementById("main");
  target?.focus({ preventScroll: true });
};

/** Remembers what had focus as the panel opened and puts focus back when it closes. */
const useFocusReturn = (isOpen: boolean) => {
  const [opener, setOpener] = useState<Element | null>(null);
  const [wasOpen, setWasOpen] = useState(false);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    // Content with autoFocus takes focus while the panel mounts, so read it before then.
    // Server rendering has no document, and nothing has focus to return to.
    setOpener(isOpen && typeof document !== "undefined" ? document.activeElement : opener);
  }

  const previouslyOpen = useRef(false);
  useEffect(() => {
    const closed = previouslyOpen.current && !isOpen;
    previouslyOpen.current = isOpen;
    if (!closed) {
      return;
    }
    // The pushed panel unmounts at once. Focus that is still somewhere on the page stays: the
    // pushed panel leaves the page usable.
    const frame = requestAnimationFrame(() => restoreLostFocus(opener));
    return () => cancelAnimationFrame(frame);
  }, [isOpen, opener]);

  return opener;
};

const restoreLostFocus = (opener: Element | null) => {
  const active = document.activeElement;
  if (!active || active === document.body || !active.isConnected) {
    restoreFocus(opener);
  }
};

/**
 * The sheet's exit animation keeps it mounted after it closes, and its focus scope then restores
 * to whatever had focus when the sheet opened, which may be gone after crossing 1400 pixels.
 * Once the sheet is actually removed, put lost focus back on the opener.
 */
const ReturnFocusWhenSheetUnmounts = ({ opener }: { opener: Element | null }) => {
  const latest = useRef(opener);
  useEffect(() => {
    latest.current = opener;
  });
  useEffect(
    () => () => {
      // After the focus scope has restored its own target.
      requestAnimationFrame(() => restoreLostFocus(latest.current));
    },
    [],
  );
  return null;
};

/** The scrolling content under the header, with the footer that stays below it. */
const PanelBody = ({
  label,
  footer,
  children,
}: Pick<ApplicationCompanion, "footer" | "children"> & { label: string }) => (
  <>
    <FrameBody role="region" aria-label={label} tabIndex={0}>
      {children}
    </FrameBody>
    <FrameFooter>{footer}</FrameFooter>
  </>
);

/** Escape reaches the panel only when no menu or popup inside it has used it. */
const closeOnEscape = (onClose: () => void) => (event: KeyboardEvent<HTMLElement>) => {
  // Escape that cancels an IME composition belongs to the composition, as in the modal sheet.
  if (event.key === "Escape" && !event.nativeEvent.isComposing) {
    onClose();
  }
};

/** Below 1400 pixels the panel is a modal sheet, like a side panel. */
const CompanionSheet = ({
  isOpen,
  onClose,
  opener,
  label,
  closeLabel,
  headerActions,
  footer,
  children,
}: Pick<
  ApplicationCompanion,
  "isOpen" | "onClose" | "closeLabel" | "headerActions" | "footer" | "children"
> & {
  opener: Element | null;
  label: string;
}) => (
  <ModalFrame
    isOpen={isOpen}
    isDismissable
    onOpenChange={(open) => {
      if (!open) {
        onClose();
      }
    }}
    classNames={{
      overlay: framedStyles.sidePanelOverlay,
      modal: framedStyles.sidePanel,
      dialog: framedStyles.sidePanelDialog,
    }}
    frame="end"
  >
    {(close) => (
      // The sheet is the same companion at a narrower width, so its sections stay named regions.
      <FrameOutlineContext value={frameRoot("companion").outline}>
        <ReturnFocusWhenSheetUnmounts opener={opener} />
        <FrameHeader title={label} closeLabel={closeLabel} close={close} actions={headerActions} />
        <PanelBody label={label} footer={footer}>
          {children}
        </PanelBody>
      </FrameOutlineContext>
    )}
  </ModalFrame>
);

// A panel the person opens moves into place; one already open as the page loads stays still.
// Returns the panel's data-opening value: true once the panel has been closed, otherwise absent.
const useOpening = (isOpen: boolean) => {
  const [hasBeenClosed, setHasBeenClosed] = useState(!isOpen);
  if (!isOpen && !hasBeenClosed) {
    setHasBeenClosed(true);
  }
  return hasBeenClosed || undefined;
};

/** Pushes page content aside from 1400 pixels, and slides over it as a modal sheet below. */
export const CompanionPanel = ({
  label,
  isOpen,
  onClose,
  closeLabel,
  resizeLabel,
  width: startingWidth = companionWidthLimits.default,
  onWidthChange,
  ...content
}: ApplicationCompanion) => {
  const push = useMediaQuery(pushQuery);
  const [width, setWidth] = useState(() => clampWidth(startingWidth));
  const panel = useRef<HTMLElement>(null);
  const panelId = useId();
  const titleId = useId();
  const opener = useFocusReturn(isOpen);
  const opening = useOpening(isOpen);

  // The document holds the width so page-level overlays, such as toasts, center beside the panel.
  useLayoutEffect(() => {
    if (!isOpen || !push) {
      return;
    }
    document.documentElement.style.setProperty("--companion-width", `${width}px`);
    return () => {
      document.documentElement.style.removeProperty("--companion-width");
    };
  }, [isOpen, push, width]);

  useEffect(() => {
    if (isOpen && push && !panel.current?.contains(document.activeElement)) {
      panel.current?.focus({ preventScroll: true });
    }
  }, [isOpen, push]);

  if (push && !isOpen) {
    return null;
  }

  const root = frameRoot("companion", styles.panel);

  return push ? (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape bubbles from the controls inside; the region itself is not a control.
    <aside
      ref={panel}
      id={panelId}
      aria-labelledby={titleId}
      tabIndex={-1}
      {...root.rootProps}
      // The shell opens the panel's column with it.
      data-companion-panel=""
      data-opening={opening}
      onKeyDown={closeOnEscape(onClose)}
    >
      <ResizeSeparator
        label={resizeLabel}
        width={width}
        panelId={panelId}
        onResize={setWidth}
        onCommit={(committed) => onWidthChange?.(committed)}
      />
      <FrameOutlineContext value={root.outline}>
        <FrameHeader
          title={label}
          titleId={titleId}
          closeLabel={closeLabel}
          close={onClose}
          actions={content.headerActions}
        />
        <PanelBody label={label} {...content} />
      </FrameOutlineContext>
    </aside>
  ) : (
    <CompanionSheet
      isOpen={isOpen}
      onClose={onClose}
      opener={opener}
      label={label}
      closeLabel={closeLabel}
      {...content}
    />
  );
};
