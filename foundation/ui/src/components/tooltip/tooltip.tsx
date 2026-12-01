import { useContext, useEffect, type ComponentProps } from "react";
import {
  Tooltip as AriaTooltip,
  TooltipContext,
  TooltipTrigger,
  TooltipTriggerStateContext,
  Focusable,
  type TooltipProps as AriaTooltipProps,
} from "react-aria-components/Tooltip";

import { popoverOffset, popoverSurface } from "../../foundations/popover";
import { isInExternalOverlay, TOOLTIP_CLOSE_DELAY, TOOLTIP_OPEN_DELAY } from "./tooltip-base";
import styles from "./tooltip.module.css";

type TooltipProps = {
  /** A focusable React Aria control with its own accessible name. */
  children: ComponentProps<typeof Focusable>["children"];
  content: string;
  placement?: AriaTooltipProps["placement"];
  isDisabled?: boolean;
  /** Connect a real DOM link or a ref-forwarding router link to the tooltip. */
  customTrigger?: boolean;
};

// React Aria intercepts Escape in a document capture listener whenever any tooltip is open.
// Close tooltips anchored outside a focused dialog or menu so they cannot swallow its Escape.
const TooltipOverlayGuard = () => {
  const state = useContext(TooltipTriggerStateContext);
  const context = useContext(TooltipContext);
  const triggerRef = context && "triggerRef" in context ? context.triggerRef : undefined;
  const isOpen = state?.isOpen ?? false;

  useEffect(() => {
    if (!state || !isOpen) {
      return;
    }

    const trigger = triggerRef?.current ?? null;

    // A trigger that opens its own menu or popover hands over to it; the hint has done its job.
    if (
      isInExternalOverlay(document.activeElement, trigger) ||
      trigger?.getAttribute("aria-expanded") === "true"
    ) {
      state.close(true);
      return;
    }

    const expanded = new MutationObserver(() => {
      if (trigger?.getAttribute("aria-expanded") === "true") {
        state.close(true);
      }
    });
    if (trigger) {
      expanded.observe(trigger, { attributes: true, attributeFilter: ["aria-expanded"] });
    }

    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Element && isInExternalOverlay(event.target, trigger)) {
        state.close(true);
      }
    };

    document.addEventListener("focusin", onFocusIn, true);
    return () => {
      expanded.disconnect();
      document.removeEventListener("focusin", onFocusIn, true);
    };
  }, [isOpen, state, triggerRef]);

  return null;
};

/**
 * Answer a brief, optional question about a control that keeps its own clear label. The child must
 * be a focusable React Aria control, or a link with `customTrigger`; `content` is plain text. Keep
 * requirements, consequences, and recovery visible beside the task instead. Use tooltips sparingly,
 * mainly to name ambiguous icon actions; clear text labels usually need none. Use field
 * descriptions for input guidance, Disclosure for occasional supporting material, and
 * StatusIndicator for a qualification beside a status value. `children` must be a focusable React
 * Aria control with its own accessible name, such as Button; for a native link or a ref-forwarding
 * router link, set `customTrigger`. `content` is plain text only, so the tooltip cannot become an
 * inaccessible container for links or buttons; prefer a short phrase or sentence, and longer text
 * wraps within a bounded width. `placement` defaults to top; pick the side that leaves nearby work
 * visible, and it flips at the viewport edge. `isDisabled` turns it off. Tooltips open on keyboard
 * focus immediately and after a hover delay, close after a short delay or with Escape, and do not
 * appear on touch, so keep the task usable without them. Do not attach the only explanation of an
 * unavailable action to a disabled button, which cannot receive focus. It uses the shared popover
 * surface, 6px from the trigger, fading in and out.
 */
export const Tooltip = ({
  children,
  content,
  placement = "top",
  isDisabled = false,
  customTrigger = false,
}: TooltipProps) => (
  <TooltipTrigger
    delay={TOOLTIP_OPEN_DELAY}
    closeDelay={TOOLTIP_CLOSE_DELAY}
    isDisabled={isDisabled}
  >
    {customTrigger ? <Focusable>{children}</Focusable> : children}
    <TooltipOverlayGuard />
    <AriaTooltip
      className={`${popoverSurface} ${styles.tooltip}`}
      placement={placement}
      offset={popoverOffset}
    >
      {content}
    </AriaTooltip>
  </TooltipTrigger>
);
