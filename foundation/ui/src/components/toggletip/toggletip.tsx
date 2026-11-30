import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Popover } from "react-aria-components/Popover";

import { popoverContainerPadding, popoverOffset, popoverSurface } from "../../foundations/popover";
import { ButtonBase } from "../button/button-base";
import { IconBase, toneIcons } from "../icon/icon-base";
import { isInExternalOverlay, useDelayed } from "../tooltip/tooltip-base";
import styles from "./toggletip.module.css";

/**
 * While open, Escape anywhere and a press outside the given parts dismiss. Escape stops there so a
 * dialog around the toggletip stays open. Focus moving into a dialog or menu that does not hold the
 * trigger dismisses too, so that newer overlay keeps its own Escape. So does the popover's hidden
 * dismiss button, which screen readers offer; it sits beside the text, outside its group. The
 * popover's own close request is not used, since it also fires when the page scrolls.
 */
const useDismissal = (
  isOpen: boolean,
  trigger: RefObject<Element | null>,
  content: RefObject<Element | null>,
  dismiss: () => void,
) => {
  const onDismiss = useEffectEvent(dismiss);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    if (isInExternalOverlay(document.activeElement, trigger.current)) {
      onDismiss();
      return;
    }

    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Element && isInExternalOverlay(event.target, trigger.current)) {
        onDismiss();
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // Cancelled too, so a native modal dialog around it does not also close on this press.
        event.stopPropagation();
        event.preventDefault();
        onDismiss();
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      const { target } = event;
      if (
        target instanceof Node &&
        !trigger.current?.contains(target) &&
        !content.current?.contains(target)
      ) {
        onDismiss();
      }
    };

    const onClick = (event: MouseEvent) => {
      const { target } = event;
      if (
        target instanceof HTMLButtonElement &&
        content.current?.contains(target) &&
        !target.closest('[role="group"]')
      ) {
        onDismiss();
      }
    };

    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("click", onClick, true);

    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [isOpen, trigger, content]);
};

/**
 * When the text shows: previewed on hover or keyboard focus after the shared delay, kept while the
 * pointer is over it, pinned by a press, and dismissed by Escape or a press elsewhere.
 */
const useToggletipState = (
  trigger: RefObject<Element | null>,
  content: RefObject<Element | null>,
) => {
  const [isHovered, setIsHovered] = useState(false);
  const [isOverContent, setIsOverContent] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const [isPinned, setIsPinned] = useState(false);
  const [isDismissed, setIsDismissed] = useState(false);
  const hoverOpen = useDelayed(isHovered || isOverContent);
  // The pointer over the text keeps it open, and the shared delay covers the move back to the
  // button and the move away.
  const wanted = isFocused || hoverOpen || isOverContent;
  // Hover or focus that shows a preview now or will once the delay passes.
  const engaged = wanted || isHovered;
  const isOpen = isPinned || (wanted && !isDismissed);

  useEffect(() => {
    if (!isOpen) {
      setIsOverContent(false);
    }
  }, [isOpen]);

  // A dismissal lasts until the preview would close anyway, then resets for the next time.
  useEffect(() => {
    if (!engaged) {
      setIsDismissed(false);
    }
  }, [engaged]);

  // Only a current or pending preview stays dismissed; after a touch pin there is none, so the
  // next hover or keyboard focus still previews.
  const dismiss = () => {
    setIsPinned(false);
    setIsDismissed(engaged);
  };

  useDismissal(isOpen, trigger, content, dismiss);

  return {
    isOpen,
    setIsHovered,
    setIsFocused,
    setIsOverContent,
    toggle: () => (isPinned ? dismiss() : setIsPinned(true)),
  };
};

/**
 * An info icon that explains something brief beside a value. It previews its text on hover or
 * keyboard focus like a tooltip, and pins it open on press or tap so it can be read at leisure. The
 * text stays open while the pointer is over it; Escape or a press elsewhere closes it. The button
 * needs a `label` that names the topic, and `children` is plain or short inline text: keep anything
 * needed to finish the task visible beside it instead. Use `tone="warning"` for a qualification the
 * reader should not miss. Supply `label`, the icon button's accessible name that names the topic,
 * such as "About this request", and `children`. Hover opens it after the shared tooltip delay and
 * keyboard focus opens it at once. Press or tap pins it open. Escape, or a press outside, closes
 * it, including while the pointer is over the text. The text is a non-modal popover on the shared
 * popover surface, not a tooltip, so it can be read and selected. tone="info" is the default;
 * tone="warning" uses the attention icon. Icons come from the shared tone icons. Every info icon in
 * Merit is a toggletip, so they all behave alike. Use Tooltip to name an icon-only action, and
 * StatusIndicator for a status qualification. Forced colors keep the icon and surface visible; on
 * coarse pointers the button widens to the touch target size.
 */
export const Toggletip = ({
  label,
  children,
  tone = "info",
}: {
  /** Names the button, such as "About this request". */
  label: string;
  children: ReactNode;
  tone?: "info" | "warning";
}) => {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const focusInContent = useRef(false);
  const { isOpen, setIsHovered, setIsFocused, setIsOverContent, toggle } = useToggletipState(
    trigger,
    content,
  );

  return (
    <>
      <ButtonBase
        ref={trigger}
        variant="quiet"
        iconOnly
        className={styles.trigger}
        data-tone={tone}
        aria-label={label}
        aria-expanded={isOpen}
        aria-controls={isOpen ? id : undefined}
        aria-describedby={isOpen ? `${id}-text` : undefined}
        onPress={toggle}
        onHoverChange={setIsHovered}
        onFocus={(event) => {
          // Focus coming back from the open text, as it does after its dismiss button, is not a
          // new request for a preview.
          const returning = focusInContent.current;
          focusInContent.current = false;
          setIsFocused(!returning && event.target.matches(":focus-visible"));
        }}
        onBlur={(event) => {
          focusInContent.current =
            event.relatedTarget instanceof Node &&
            Boolean(content.current?.contains(event.relatedTarget));
          setIsFocused(false);
        }}
      >
        <IconBase name={toneIcons[tone]} />
      </ButtonBase>
      <Popover
        ref={content}
        isOpen={isOpen}
        isNonModal
        triggerRef={trigger}
        placement="bottom start"
        offset={popoverOffset}
        containerPadding={popoverContainerPadding}
        className={`${popoverSurface} ${styles.content}`}
        onPointerEnter={() => setIsOverContent(true)}
        onPointerLeave={() => setIsOverContent(false)}
      >
        <div id={id} role="group" aria-label={label}>
          <div id={`${id}-text`}>{children}</div>
        </div>
      </Popover>
    </>
  );
};
