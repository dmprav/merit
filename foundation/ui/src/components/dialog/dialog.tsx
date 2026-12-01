import { useSyncExternalStore, type ReactNode } from "react";
import { Dialog, DialogTrigger } from "react-aria-components/Dialog";
import { Popover, type PopoverProps } from "react-aria-components/Popover";

import {
  popoverContainerPadding,
  popoverMaxHeight,
  popoverOffset,
  popoverSurface,
} from "../../foundations/popover";
import { DialogContent, DialogFrameContext } from "./dialog-content";
import styles from "./dialog.module.css";
import { FrameHeader, frameRoot } from "./frame";
import { FramedDialog, type FramedDialogProps } from "./framed-dialog";
import { RetainedDialogContent } from "./modal-frame";

export { DialogContent, DialogSection } from "./dialog-content";
export { FrameFooter } from "./frame";

/**
 * The frames for a focused task or reference material that should preserve the surrounding work;
 * choose the frame by what the person needs to do. ModalDialog is a centered dialog for a bounded
 * task, such as reading short information or a submitted record; forms use FormDialog and
 * consequential actions use ConfirmationDialog. Frames have no visual options; a new task gets a
 * new frame, not an option on an existing one. Supply `title`. ModalDialog and SidePanel take a
 * `trigger` or controlled isOpen and onOpenChange; omit `trigger` for a dialog the feature opens
 * itself, and focus returns to where it was. For work within a fixed parent, add `context` and a
 * localized `contextLabel`, such as "Round: Community grants". Inside ModalDialog and SidePanel,
 * put the body in DialogContent. The close control is labelled "Close dialog". Backdrop presses
 * never dismiss a modal dialog or side panel; isDismissDisabled guards close, Escape and outside
 * dismissal together while an operation must stay visible. Modal surfaces use the dialog shadow and
 * the panel radius. Focus is contained and returns to the trigger.
 */
export const ModalDialog = (props: FramedDialogProps) => <FramedDialog {...props} frame="center" />;

/**
 * Records related to a row, in a full-height panel at the end edge, full screen up to 600px wide.
 * Keep related records as native links. It takes the same `title`, `trigger` or controlled isOpen
 * and onOpenChange, `context` and DialogContent body as ModalDialog.
 */
export const SidePanel = (props: FramedDialogProps) => <FramedDialog {...props} frame="end" />;

const compactQuery = "(max-width: 600px)";

const subscribeViewport = (onChange: () => void) => {
  const media = window.matchMedia(compactQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
};

const isCompactViewport = () => window.matchMedia(compactQuery).matches;

const pixelAlignedTriggerRect = (target: Element) => {
  const rect = target.getBoundingClientRect();
  // Positioning rounds to CSS pixels; matching bounds prevents a fractional
  // fit from flipping and resizing the picker inside its ResizeObserver.
  const top = Math.floor(rect.top);
  return new DOMRect(rect.x, top, rect.width, Math.ceil(rect.bottom) - top);
};

type FloatingDialogProps = {
  title: string;
  trigger: ReactNode;
  isOpen?: boolean;
  onOpenChange?: (isOpen: boolean) => void;
  isDismissDisabled?: boolean;
  placement?: PopoverProps["placement"];
};

const FloatingDialog = ({
  title,
  trigger,
  children,
  footer,
  isOpen,
  onOpenChange,
  placement,
  appearance,
  isDismissDisabled = false,
}: FloatingDialogProps & {
  footer?: ReactNode;
  appearance: "reference" | "picker";
  children: ReactNode | ((props: { close: () => void }) => ReactNode);
}) => {
  const compact = useSyncExternalStore(subscribeViewport, isCompactViewport, () => false);
  const picker = appearance === "picker";

  return (
    <DialogTrigger
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (open || !isDismissDisabled) {
          onOpenChange?.(open);
        }
      }}
    >
      {trigger}
      <Popover
        className={`${popoverSurface} ${styles.popover}`}
        data-appearance={appearance}
        placement={compact ? "bottom end" : (placement ?? "right bottom")}
        offset={popoverOffset}
        containerPadding={popoverContainerPadding}
        maxHeight={popoverMaxHeight}
        getTargetRect={picker ? pixelAlignedTriggerRect : undefined}
        // Pickers lock background scrolling so nested forms do not dismiss their parent.
        isNonModal={!compact && !picker}
        isKeyboardDismissDisabled={isDismissDisabled}
        shouldCloseOnInteractOutside={() => !isDismissDisabled}
      >
        {({ isExiting }) => (
          <RetainedDialogContent isOpen={!isExiting}>
            <Dialog
              {...(picker ? { className: styles.dialog } : frameRoot("popover", styles.dialog))}
              aria-label={picker ? title : undefined}
            >
              {({ close }) => {
                const content = typeof children === "function" ? children({ close }) : children;

                return (
                  <DialogFrameContext value={{ framed: !picker, title }}>
                    {picker ? (
                      content
                    ) : (
                      <>
                        <FrameHeader
                          title={title}
                          isDismissDisabled={isDismissDisabled}
                          close={close}
                        />
                        <DialogContent footer={footer}>{content}</DialogContent>
                      </>
                    )}
                  </DialogFrameContext>
                );
              }}
            </Dialog>
          </RetainedDialogContent>
        )}
      </Popover>
    </DialogTrigger>
  );
};

/**
 * Reference material beside a value: a persistent heading and close control above a
 * keyboard-scrollable body, with optional utilities in a tinted footer. Pass content directly,
 * since it supplies its own body. It always needs a `trigger` to anchor to, and can add controlled
 * isOpen and onOpenChange. It uses the shared popover surface, 6px from the trigger, fading in and
 * out.
 */
export const PopoverDialog = (
  props: FloatingDialogProps & {
    /** Utility content below the body. */
    footer?: ReactNode;
    children: ReactNode | ((props: { close: () => void }) => ReactNode);
  },
) => <FloatingDialog {...props} appearance="reference" />;

/**
 * A picker or small filter panel. The title names the dialog without a decorative header, and there
 * is no visible close control: it dismisses with Escape or a press outside, and React Aria adds a
 * hidden dismiss button for screen readers. Its `title` is required and always needs a `trigger` to
 * anchor to; it can add controlled isOpen and onOpenChange. A picker holding a ChoiceList has no
 * padding of its own, so the list is its one scroll container and its scrollbar sits at the picker
 * edge. It uses the shared popover surface, 6px from the trigger, fading in and out.
 */
export const PickerPopover = (
  props: FloatingDialogProps & {
    children: ReactNode | ((props: { close: () => void }) => ReactNode);
  },
) => <FloatingDialog {...props} appearance="picker" />;
