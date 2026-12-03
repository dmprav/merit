import { createElement, type ReactNode, type Ref } from "react";

import styles from "./panel.module.css";

/**
 * A bordered region that groups related content or fields apart from the page around it, such as
 * one criterion's fields or a reviewer's invitation. As a fieldset, its legend sits on the border.
 * padding is a step in the shared spacing scale; arrange the content inside with Stack. Use it when
 * related content or fields need a boundary of their own within the page. `as` is div (the
 * default), section for a named region (give it aria-label or aria-labelledby), or fieldset for a
 * group of fields, whose legend sits on the border, for example Text as="legend" variant="caption".
 * `padding` is 4 (the default), 5 or 6. Panel itself only draws the hairline border with the panel
 * radius. `id` is available for labelling references.
 */
export const Panel = ({
  as = "div",
  padding = 4,
  children,
  ...props
}: {
  as?: "div" | "section" | "fieldset";
  padding?: 4 | 5 | 6;
  children: ReactNode;
  id?: string;
  ref?: Ref<HTMLElement>;
  tabIndex?: -1;
  "aria-describedby"?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}) => createElement(as, { ...props, className: styles.panel, "data-padding": padding }, children);
