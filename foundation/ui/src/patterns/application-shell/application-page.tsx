import { useEffect, useRef, type ReactNode } from "react";

import { Breadcrumbs } from "../../components/breadcrumbs/breadcrumbs";
import alternateStyles from "./application-alternate-page.module.css";
import styles from "./application-shell.module.css";

/**
 * The page inside the shell: the main landmark, breadcrumbs, responsive gutters and width. Pass the
 * current location through `locationKey` so navigation moves focus to main. Use `contained` for a
 * workspace whose desktop panes stay within the viewport, where the feature owns the pane
 * arrangement and compact screens return to document scrolling. Use `centered` to center the content
 * in the page area, such as a single message. `width` is "standard" or "full". Use
 * meaningful parent destinations in the breadcrumb trail; the feature chooses which context a
 * parent link restores. Record editing and workflow actions belong with the page content, not in
 * `breadcrumbAction`.
 */
export const ApplicationPage = ({
  locationKey,
  breadcrumb,
  breadcrumbLabel,
  breadcrumbAction,
  contained = false,
  width = "standard",
  centered = false,
  children,
}: {
  /** Changes with the current location so navigation focuses main. */
  locationKey: string;
  breadcrumb: readonly ReactNode[] | null;
  breadcrumbLabel: string;
  /** A personal navigation action beside the current location, such as pinning it. */
  breadcrumbAction?: ReactNode;
  /** Keeps desktop panes within the viewport; the feature owns the pane arrangement. */
  contained?: boolean;
  width?: "standard" | "full";
  /** Centers the content in the page area. */
  centered?: boolean;
  children: ReactNode;
}) => {
  const main = useRef<HTMLElement>(null);

  useEffect(() => {
    main.current?.focus({ preventScroll: true });
  }, [locationKey]);

  return (
    <>
      {(!!breadcrumb?.length || breadcrumbAction != null) && (
        <div className={styles.topbar}>
          {breadcrumb != null && <Breadcrumbs label={breadcrumbLabel} items={breadcrumb} />}
          {breadcrumbAction}
        </div>
      )}
      {/*
        The page's one scrolling region below the fixed top bar. A contained page keeps it still and
        scrolls its own regions instead, so its header, tabs, and side panels stay in place.
      */}
      <div
        className={styles.scroller}
        data-scroll-restoration-id="main"
        data-contained={contained || undefined}
      >
        <main
          id="main"
          ref={main}
          tabIndex={-1}
          className={[
            styles.content,
            width === "full" && styles.wide,
            centered && styles.centered,
            contained && styles.contained,
          ]
            .filter(Boolean)
            .join(" ")}
        >
          {children}
        </main>
      </div>
    </>
  );
};

/**
 * Full-page recovery that replaces the frame when no usable work context remains, such as an
 * inaccessible workspace. Apps supply a safe return destination and account controls. Keep the
 * shell's navigation when a page fails inside an accessible workspace.
 */
export const ApplicationRecovery = ({
  locationKey,
  returnLink,
  account,
  brand,
  children,
}: {
  locationKey: string;
  returnLink: ReactNode;
  account: ReactNode;
  brand: ReactNode;
  children: ReactNode;
}) => {
  const main = useRef<HTMLElement>(null);

  useEffect(() => {
    main.current?.focus({ preventScroll: true });
  }, [locationKey]);

  return (
    <div className={alternateStyles.recovery}>
      <header className={alternateStyles.recoveryHeader}>
        <div className={alternateStyles.recoveryReturn}>{returnLink}</div>
        <div className={alternateStyles.recoveryAccount}>{account}</div>
      </header>
      <main id="main" ref={main} tabIndex={-1} className={alternateStyles.recoveryContent}>
        <div className={alternateStyles.recoveryBrand} aria-hidden="true">
          {brand}
        </div>
        {children}
      </main>
    </div>
  );
};

/**
 * A page outside the workspace frame, such as sign-in, an invitation, or choosing where to work.
 * brand is the home link; main content receives focus whenever locationKey changes.
 */
export const ApplicationStandalonePage = ({
  locationKey,
  brand,
  children,
}: {
  locationKey: string;
  brand: ReactNode;
  children: ReactNode;
}) => {
  const main = useRef<HTMLElement>(null);

  useEffect(() => {
    main.current?.focus({ preventScroll: true });
  }, [locationKey]);

  return (
    <div className={alternateStyles.standalone}>
      <header className={alternateStyles.standaloneHeader}>
        <span className={alternateStyles.standaloneBrand}>{brand}</span>
      </header>
      <main id="main" ref={main} tabIndex={-1} className={alternateStyles.standaloneContent}>
        {children}
      </main>
    </div>
  );
};

/** Page content in the shell's scrolling frame without navigation, for previews of feature pages. */
export const ApplicationStage = ({ children }: { children: ReactNode }) => (
  <div className={`${styles.shell} ${styles.stageOnly}`}>
    <div className={styles.stage}>{children}</div>
  </div>
);

/** Preview-only frame that keeps synthetic story controls above and outside the product frame. */
export const StoryControlsFrame = ({
  label,
  controls,
  children,
}: {
  label: string;
  controls: ReactNode;
  children: ReactNode;
}) => (
  <div className={styles.storyFrame}>
    <section aria-label="Story controls" className={styles.storyControls}>
      <h2>Story controls: {label}</h2>
      {controls}
    </section>
    <div className={styles.storyProduct}>{children}</div>
  </div>
);
