import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

import styles from "./companion-panel.module.css";

/** Resizing is limited to these widths, in CSS pixels. */
export const companionWidthLimits = { min: 400, max: 560, default: 448 } as const;

const keyboardStep = 16;

/** A press that moves less than this many pixels is a click, not a drag. */
const clickSlop = 3;

export const clampWidth = (width: number) =>
  Math.min(companionWidthLimits.max, Math.max(companionWidthLimits.min, Math.round(width)));

/** Moving the separator left widens the panel; Home and End jump to the limits. */
const widthAfterKey = (key: string, width: number) => {
  switch (key) {
    case "ArrowLeft":
      return width + keyboardStep;
    case "ArrowRight":
      return width - keyboardStep;
    case "Home":
      return companionWidthLimits.min;
    case "End":
      return companionWidthLimits.max;
    default:
      return null;
  }
};

/** A window splitter on the panel's leading edge; dragging left widens the panel. */
export const ResizeSeparator = ({
  label,
  width,
  panelId,
  onResize,
  onCommit,
}: {
  label: string;
  width: number;
  panelId: string;
  onResize: (width: number) => void;
  onCommit: (width: number) => void;
}) => {
  const [dragging, setDragging] = useState(false);
  const origin = useRef({ x: 0, width });
  const moved = useRef(false);
  const latest = useRef(width);
  const resize = useEffectEvent(onResize);
  const commit = useEffectEvent(onCommit);

  useEffect(() => {
    if (!dragging) {
      return;
    }

    const move = (event: globalThis.PointerEvent) => {
      if (Math.abs(event.clientX - origin.current.x) >= clickSlop) {
        moved.current = true;
      }
      if (!moved.current) {
        return;
      }
      latest.current = clampWidth(origin.current.width + origin.current.x - event.clientX);
      resize(latest.current);
    };

    const end = (event: globalThis.PointerEvent) => {
      setDragging(false);
      if (moved.current) {
        commit(latest.current);
      } else if (event.type === "pointerup") {
        // A press without dragging is the single-pointer way to resize: toggle default and widest.
        const next =
          origin.current.width === companionWidthLimits.default
            ? companionWidthLimits.max
            : companionWidthLimits.default;
        resize(next);
        commit(next);
      }
    };

    document.body.style.userSelect = "none";
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", end);
    document.addEventListener("pointercancel", end);
    return () => {
      document.body.style.userSelect = "";
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", end);
      document.removeEventListener("pointercancel", end);
    };
  }, [dragging]);

  const startDragging = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.currentTarget.focus();
    origin.current = { x: event.clientX, width };
    latest.current = width;
    moved.current = false;
    setDragging(true);
  };

  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = widthAfterKey(event.key, width);
    if (next == null) {
      return;
    }
    event.preventDefault();
    const clamped = clampWidth(next);
    if (clamped !== width) {
      // A drag still in progress commits from here, not from where the pointer left it.
      latest.current = clamped;
      onResize(clamped);
      onCommit(clamped);
    }
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-controls={panelId}
      aria-valuenow={width}
      aria-valuemin={companionWidthLimits.min}
      aria-valuemax={companionWidthLimits.max}
      tabIndex={0}
      className={styles.separator}
      data-dragging={dragging || undefined}
      onPointerDown={startDragging}
      onKeyDown={step}
    />
  );
};
