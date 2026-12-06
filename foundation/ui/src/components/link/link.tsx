import type { ComponentProps } from "react";

import styles from "./link.module.css";

/**
 * Router adapters, such as TanStack Router's createLink, supply navigation and preloading through
 * the click, hover, focus, and touch handlers; features supply the destination and its name.
 */
type LinkProps = Pick<
  ComponentProps<"a">,
  | "children"
  | "href"
  | "target"
  | "rel"
  | "download"
  | "hrefLang"
  | "ref"
  | "id"
  | "onClick"
  | "onFocus"
  | "onBlur"
  | "onMouseEnter"
  | "onMouseLeave"
  | "onTouchStart"
  | "aria-label"
  | "aria-current"
  | "aria-describedby"
> & {
  /**
   * inline underlines a destination within prose; standalone adds a control-sized target for a
   * separate destination; row makes a whole list row the destination, with its title and
   * supporting lines stacked. primary, secondary, and quiet match the adjacent buttons.
   */
  variant?: "inline" | "standalone" | "row" | "primary" | "secondary" | "quiet";
  /** Button-shaped links only: large for a prominent entry point on a public page. */
  size?: "regular" | "large";
  /** A quiet link at the start of a row, so its content aligns with the surrounding text like Button's start. */
  alignment?: "default" | "start";
};

/**
 * A destination: a native anchor, or a router link through the router's adapter, such as TanStack
 * Router's createLink. Use Link for destinations and Button for commands; links share Button's
 * hover, press, and focus treatments. Supply `href` and `children`. Router adapters supply
 * navigation and preloading through onClick, onFocus, onMouseEnter, and onTouchStart. Keep labels
 * specific to their destination ("View supporting evidence", not "Click here"). When a link opens a
 * new tab (target="_blank", rel="noopener noreferrer"), announce it, for example with
 * aria-label="Applicant website (opens in a new tab)". Use aria-current to mark the current page in
 * a set of links. A standalone link may have a leading or trailing Icon; a row link's list
 * separates its rows, and the row is outdented by its padding so its text meets the content edge;
 * its container needs a --space-3 inline gutter (as a page or section has) for the row's hover and
 * focus background to extend into.
 */
export const Link = ({
  variant = "inline",
  size = "regular",
  alignment = "default",
  children,
  ...props
}: LinkProps) => {
  if (variant === "row") {
    return (
      <a {...props} className={styles.row}>
        {children}
      </a>
    );
  }

  if (variant === "inline" || variant === "standalone") {
    return (
      <a
        {...props}
        className={variant === "standalone" ? `${styles.text} ${styles.standalone}` : styles.text}
      >
        {children}
      </a>
    );
  }

  return (
    <a
      {...props}
      className={styles.button}
      data-variant={variant}
      data-size={size === "large" ? size : undefined}
      data-alignment={variant === "quiet" && alignment === "start" ? alignment : undefined}
    >
      {children}
    </a>
  );
};
