import {
  createContext,
  createElement,
  use,
  type ComponentProps,
  type ReactNode,
  type Ref,
} from "react";
import { Dialog, Heading } from "react-aria-components/Dialog";
import { useTranslation } from "react-i18next";

import scrollStyles from "../../foundations/scroll-area.module.css";
import { ButtonBase } from "../button/button-base";
import { IconBase } from "../icon/icon-base";
import styles from "./frame.module.css";

/**
 * Where a frame sits. Each placement sets one gutter, so header, body, feedback, and footer
 * share it: `center`, `end`, and `companion` use the dialog gutter, `popover` a tighter one,
 * and `pane` the workspace's inset.
 */
export type FramePlacement = "center" | "end" | "popover" | "companion" | "pane";

/**
 * What the surrounding frame decides for the sections inside it. `kind` sets their emphasis and
 * boundary: a page and a reference pane keep the scale of their material, a compact frame body
 * caps and quiets its headings, and a reading body keeps them no smaller than its text. `level` is
 * the next heading level, `insideSection` whether it comes from a section, `regions` whether
 * sections are named regions (pages, panes and companions) or unnamed groups (dialogs and popovers),
 * and `parallel` whether the next sections sit side by side in a columns set.
 */
export type FrameOutline = {
  kind: "page" | "compact" | "reference" | "reading";
  level: 2 | 3 | 4 | 5;
  insideSection: boolean;
  regions: boolean;
  /**
   * Whether the frame's header bar carries a title heading. Without one, such as a reference pane
   * whose bar holds only a toolbar, the body's sections start at h2.
   */
  barTitled: boolean;
  /**
   * Whether the next sections are parallel, side by side in a `Sections layout="columns"`. Parallel
   * sections repeat one structure, so only they are named regions; the sections inside them are
   * unnamed groups and the page never lists the same landmark twice.
   */
  parallel: boolean;
};

/**
 * The outline of the frame around its descendants: a page's outside any frame. A frame root
 * starts it afresh, a frame body sets its kind, and a section provides the next heading level to
 * its content. A disclosure inside a section advances the level for its panel.
 */
export const FrameOutlineContext = createContext<FrameOutline>({
  kind: "page",
  level: 2,
  insideSection: false,
  regions: true,
  barTitled: true,
  parallel: false,
});

/** The outline of the frame around the caller. */
export const useFrameOutline = () => use(FrameOutlineContext);

/** The heading level below the given one, capped at h5. */
export const nextHeadingLevel: Record<FrameOutline["level"], FrameOutline["level"]> = {
  2: 3,
  3: 4,
  4: 5,
  5: 5,
};

type FrameElementProps =
  | ({ as: "dialog" } & Omit<ComponentProps<typeof Dialog>, "className" | "style">)
  | ({ as: "div" | "aside" | "section" } & Omit<ComponentProps<"aside">, "className" | "style">);

/**
 * Renders the frame's element and starts a fresh outline at h3 beneath its title (h2 when `barTitled` is false). Panes and
 * companions name their regions. Without a layout placement, an overlay only gets the outline.
 * A companion sheet uses the end layout with the companion outline.
 */
export const FrameRoot = ({
  placement,
  outlinePlacement = placement ?? "center",
  barTitled = true,
  className,
  ...element
}: FrameElementProps & {
  placement?: FramePlacement;
  outlinePlacement?: FramePlacement;
  /** False when the bar holds no title heading, so the body's outline starts at h2. */
  barTitled?: boolean;
  className?: string;
}) => {
  const outline: FrameOutline = {
    kind: "compact",
    level: barTitled ? 3 : 2,
    insideSection: false,
    regions: outlinePlacement === "pane" || outlinePlacement === "companion",
    barTitled,
    parallel: false,
  };
  const rootProps = {
    className: [placement && styles.frame, className].filter(Boolean).join(" "),
    "data-frame": placement,
  };

  let root: ReactNode;
  if (element.as === "dialog") {
    const { as: _as, ...props } = element;
    root = <Dialog {...props} {...rootProps} />;
  } else {
    const { as: tag, ...props } = element;
    root = createElement(tag, { ...props, ...rootProps });
  }

  return <FrameOutlineContext value={outline}>{root}</FrameOutlineContext>;
};

/**
 * The header bar. Its edge appears once the body scrolls under it. `actions` are the trailing
 * controls, outdented so a close glyph ends at the gutter.
 */
export const FrameBar = ({ children, actions }: { children: ReactNode; actions?: ReactNode }) => (
  <div className={`${styles.header} ${scrollStyles.dividerAfterStart}`} data-dialog-header>
    {children}
    {actions && <div className={styles.actions}>{actions}</div>}
  </div>
);

/**
 * The title with optional context and status beside it. Renders the dialog's accessible
 * heading unless `plain` asks for an ordinary heading outside a React Aria dialog.
 */
export const FrameTitle = ({
  title,
  plain = false,
  titleId,
  titleRef,
  focusable = false,
  context,
  contextLabel,
  meta,
}: {
  title: ReactNode;
  plain?: boolean;
  titleId?: string;
  titleRef?: Ref<HTMLHeadingElement>;
  /** Lets code move focus to the title, such as when a pane's task opens. */
  focusable?: boolean;
  /** Fixed parent context that orients the task. */
  context?: string;
  /** Localized relationship label, such as “Round”. */
  contextLabel?: string;
  /** Compact status beside the title. */
  meta?: ReactNode;
}) => (
  <div className={styles.heading}>
    {plain ? (
      <h2
        id={titleId}
        ref={titleRef}
        tabIndex={focusable ? -1 : undefined}
        className={styles.title}
      >
        {title}
      </h2>
    ) : (
      <Heading slot="title" className={styles.title}>
        {title}
      </Heading>
    )}
    {meta}
    {context && (
      <span className={styles.context} data-dialog-context>
        {contextLabel && <>{contextLabel}: </>}
        {context}
      </span>
    )}
  </div>
);

/** The header of a dialog, popover, or companion: title, optional context, and close. */
export const FrameHeader = ({
  title,
  titleId,
  context,
  contextLabel,
  closeLabel,
  isDismissDisabled,
  close,
  actions,
}: {
  title: string;
  titleId?: string;
  context?: string;
  contextLabel?: string;
  /** Defaults to the shared “Close dialog” message. */
  closeLabel?: string;
  isDismissDisabled?: boolean;
  close: () => void;
  /** Utilities before the close control. */
  actions?: ReactNode;
}) => {
  const { t } = useTranslation("common");

  return (
    <FrameBar
      actions={
        <>
          {actions}
          <ButtonBase
            slot={null}
            variant="quiet"
            iconOnly
            aria-label={closeLabel ?? t("closeDialog")}
            isDisabled={isDismissDisabled}
            onPress={close}
          >
            <IconBase name="close" />
          </ButtonBase>
        </>
      }
    >
      <FrameTitle
        title={title}
        plain={titleId !== undefined}
        titleId={titleId}
        context={context}
        contextLabel={contextLabel}
      />
    </FrameBar>
  );
};

/**
 * The only part of a frame that scrolls. Keyboard-scrollable and named by `label`. `framed`
 * gives it the frame's gutters; nested content leaves them to its surroundings. `reading` sets
 * reading typography and `reference` marks a reference pane's material; together they decide the
 * outline the body gives its sections, which start at h3, or below a section the body sits in.
 */
export const FrameBody = ({
  framed = true,
  reading = false,
  reference = false,
  children,
  ...props
}: Omit<ComponentProps<"div">, "className"> & {
  framed?: boolean;
  reading?: boolean;
  reference?: boolean;
}) => {
  const outer = useFrameOutline();
  const outline: FrameOutline = {
    ...outer,
    kind: reference ? "reference" : reading ? "reading" : "compact",
    level: outer.barTitled && outer.level === 2 ? 3 : outer.level,
  };

  return (
    <div
      {...props}
      className={styles.body}
      data-framed={framed || undefined}
      data-reading={reading || undefined}
      data-reference-body={reference || undefined}
      data-frame-body
    >
      <FrameOutlineContext value={outline}>{children}</FrameOutlineContext>
    </div>
  );
};

/** Wraps a body with its footer where a frame's children supply both, as `DialogContent` does. */
export const FrameContent = ({
  framed,
  children,
  ...props
}: Omit<ComponentProps<"div">, "className"> & { framed: boolean }) => (
  <div {...props} className={styles.content} data-framed={framed || undefined}>
    {children}
  </div>
);

/**
 * The fixed footer area: feedback above the actions, so an outcome sits directly over the button
 * that caused it. Its edge shows while content continues below. `sticky` keeps it in view at the
 * end of a pane that scrolls around it. Use it directly only where a surface's own body scrolls
 * around it, as Form does with stickyActions in a workspace pane (`sticky`). `framed`, the default,
 * gives it the frame's gutters. A centered dialog scrolls as a whole, with its footer
 * scrolling with the content, in two cases: at or below 30rem of viewport height, and at any height
 * when the header, feedback and footer leave the body less than 4rem (enlarged text, a long title,
 * long feedback). Do not rely on its actions staying in view. The assistant panel's footer stays
 * fixed at every height.
 */
export const FrameFooter = ({
  framed = true,
  sticky = false,
  feedback,
  children,
}: {
  framed?: boolean;
  sticky?: boolean;
  /** Persistent outcome feedback above the actions. */
  feedback?: ReactNode;
  children?: ReactNode;
}) =>
  (feedback || children) && (
    <div
      className={`${styles.footer} ${scrollStyles.dividerUntilEnd}`}
      data-framed={framed || undefined}
      data-sticky={sticky || undefined}
      data-frame-footer
    >
      {feedback && (
        <div className={styles.feedback} data-dialog-feedback>
          {feedback}
        </div>
      )}
      {children && (
        <div className={styles.footerActions} data-dialog-footer>
          {children}
        </div>
      )}
    </div>
  );
