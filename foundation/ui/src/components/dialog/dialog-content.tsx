import { createContext, useContext, type FocusEvent, type ReactNode } from "react";

import { FrameBody, FrameContent, FrameFooter } from "./frame";

const unframed = { framed: false };
/** Framed surfaces give their content the frame's gutters; nested content starts unframed. */
export const DialogFrameContext = createContext<{ framed: boolean; title?: string }>(unframed);

type DialogContentProps = {
  /** Names the scrolling region; defaults to the enclosing dialog's title. */
  label?: string;
  children: ReactNode;
  footer?: ReactNode;
  /** Persistent outcome feedback above the action footer, outside the scrolling body. */
  feedback?: ReactNode;
  reading?: boolean;
  role?: "region" | "group";
};

/**
 * Reveals a focused control fully, including its scroll padding. WebKit's own focus
 * scrolling ignores scroll padding and can align only a field's text area with the
 * scrolling edge, which leaves the field's border clipped.
 */
const revealFocusedControl = (event: FocusEvent<HTMLDivElement>) => {
  const content = event.currentTarget;
  const target = event.target;
  if (
    target instanceof HTMLElement &&
    content.contains(target) &&
    !target.hasAttribute("data-dialog-body")
  ) {
    target.scrollIntoView({ block: "nearest" });
  }
};

/**
 * A named, keyboard-scrollable body with optional persistent feedback and actions. Works directly
 * inside ModalDialog or SidePanel, or inside a bounded form; PopoverDialog supplies its own body.
 * `children` scroll, `feedback` stays above the `footer` actions, `reading` sets reading
 * typography, and `label` renames the scroll region. Group content into titled sections with
 * `Sections` and `Section` from `@merit/ui/sections`; the body decides their headings and the
 * boundary between them. Dialogs, popovers and the assistant panel get their FrameFooter through
 * DialogContent.
 */
export const DialogContent = ({
  label,
  children,
  footer,
  feedback,
  reading = false,
  role = "region",
}: DialogContentProps) => {
  const frame = useContext(DialogFrameContext);

  return (
    <FrameContent framed={frame.framed} data-dialog-content onFocus={revealFocusedControl}>
      <DialogFrameContext value={unframed}>
        <FrameBody
          framed={frame.framed}
          reading={reading}
          data-dialog-body
          tabIndex={0}
          role={role}
          aria-label={label ?? frame.title}
        >
          {children}
        </FrameBody>
        <FrameFooter framed={frame.framed} feedback={feedback}>
          {footer}
        </FrameFooter>
      </DialogFrameContext>
    </FrameContent>
  );
};
