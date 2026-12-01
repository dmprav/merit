import type { ReactNode } from "react";

import styles from "./visually-hidden.module.css";

/**
 * Content for assistive technology only, such as a heading that names a region whose purpose the
 * layout already shows. Prefer visible text: reach for VisuallyHidden only when a visible label
 * would repeat what the layout already makes clear. For field labels, use the field's isLabelHidden
 * instead; it keeps the label as the accessible name with its validation and requirement semantics.
 * `as` is span (the default), div, h2 or h3; use a heading element when it names a region. Supply
 * `children` and an `id` when another element references it, for example a section with
 * aria-labelledby="history-title" and VisuallyHidden as="h2" id="history-title".
 */
export const VisuallyHidden = ({
  as: Element = "span",
  id,
  children,
}: {
  as?: "span" | "div" | "h2" | "h3";
  id?: string;
  children: ReactNode;
}) => (
  <Element id={id} className={styles.hidden}>
    {children}
  </Element>
);
