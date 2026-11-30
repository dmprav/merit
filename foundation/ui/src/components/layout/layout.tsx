import { createElement, type AriaRole, type ReactNode } from "react";

import styles from "./layout.module.css";

/** Semantics a caller can give the flow; the primitive owns its own presentation. */
type FlowProps = {
  children?: ReactNode;
  id?: string;
  role?: AriaRole;
  hidden?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
};

type LayoutProps = FlowProps & {
  as?: "div" | "section" | "article" | "ul" | "ol" | "dl";
  /**
   * A step in the shared spacing scale, applied between direct children. 0 suits children that
   * carry their own padding, such as whole-row links.
   */
  gap?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
};

type StackProps = Omit<LayoutProps, "gap"> & {
  /**
   * A step in the shared spacing scale, or "section" for the space between consecutive sections
   * of a page or pane.
   */
  gap?: LayoutProps["gap"] | "section";
  /**
   * Rule off direct children, such as entries in a record list: between puts a subtle rule
   * centered in each gap.
   */
  divided?: "between";
};

type InlineProps = LayoutProps & {
  align?: "start" | "center" | "baseline" | "end";
  justify?: "start" | "end" | "between";
};

/**
 * Flow primitives for recurring vertical and horizontal arrangement and readable line length inside
 * a component. Stack arranges direct children vertically with a default gap of 4. Set
 * divided="between" to rule off entries with a subtle rule centered in each gap. Use gap 0 when
 * entries carry their own padding, such as whole-row links. `gap` is a step of the spacing scale, 0
 * to 8; Stack also takes gap="section" for consecutive sections of a page or pane. Choose the
 * element with `as` (section, article, ul, ol, dl and so on) and supply li children for lists. The
 * caller owns landmarks, headings, and list items; the primitives add none, so keep DOM order
 * meaningful. They accept semantics (`as`, `id`, `role`, `aria-label`, `aria-labelledby`, `hidden`)
 * but no className or style; put columns, borders and breakpoints on the feature's own element. Use
 * Divider for a single rule between blocks.
 */
export const Stack = ({ as = "div", gap = 4, divided, ...props }: StackProps) =>
  createElement(as, {
    ...props,
    "data-gap": gap,
    "data-divided": divided,
    className: styles.stack,
  });

/**
 * Horizontal flow that wraps in DOM order; alignment applies to each wrapped line. It centers
 * children vertically and wraps them in reading order with a default gap of 2. `align`: start for a
 * short action at the top of multiline content, end for controls sharing the bottom edge of fields,
 * baseline for differently sized text. `justify`: between separates context from its action; end
 * aligns an action group to the end. Check the wrapped result.
 */
export const Inline = ({
  as = "div",
  gap = 2,
  align = "center",
  justify = "start",
  ...props
}: InlineProps) =>
  createElement(as, {
    ...props,
    "data-gap": gap,
    "data-align": align,
    "data-justify": justify,
    className: styles.inline,
  });

/**
 * Constrain prose without narrowing surrounding controls or comparison columns. Reading keeps the
 * line breaks of text people wrote and wraps long unbroken values. It uses reading typography
 * unless prose is false, for prose that sits within a compact summary. It constrains prose to the
 * reading measure.
 */
export const Reading = ({
  as = "div",
  prose = true,
  ...props
}: FlowProps & {
  as?: "div" | "section" | "article" | "p";
  prose?: boolean;
}) =>
  createElement(as, {
    ...props,
    "data-prose": prose || undefined,
    className: styles.reading,
  });
