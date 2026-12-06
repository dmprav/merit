import {
  createContext,
  useContext,
  useState,
  type FocusEventHandler,
  type ReactNode,
  type MouseEvent,
  type Ref,
} from "react";
import { Heading } from "react-aria-components/Dialog";

import { ButtonBase } from "../../components/button/button-base";
import { ModalFrame } from "../../components/dialog/modal-frame";
import { IconBase } from "../../components/icon/icon-base";
import { compactQuery, useMediaQuery } from "../../foundations/viewport";
import styles from "./application-shell.module.css";
import sidebarStyles from "./application-sidebar.module.css";
import { CompanionPanel, type ApplicationCompanion } from "./companion-panel";
import {
  LocationKeyContext,
  useCloseOnLocationChange,
  focusMainAfterRestore,
  useBreakpointNavigationFocus,
} from "./navigation-state";

export {
  ApplicationContextOption,
  ApplicationContextLinks,
  ApplicationContext,
  ApplicationNavigationGroup,
  ApplicationNavigationButton,
  ApplicationDocumentationLink,
  ApplicationAccount,
} from "./application-sidebar-controls";
export {
  ApplicationPage,
  ApplicationRecovery,
  ApplicationStandalonePage,
  ApplicationStage,
  StoryControlsFrame,
} from "./application-page";

/** Whether a click inside the drawer is a plain click on a real link, which navigates away. */
const navigatesAway = (event: MouseEvent) => {
  const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
  return (
    link &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey &&
    link.getAttribute("target") !== "_blank" &&
    link.getAttribute("aria-disabled") !== "true"
  );
};

const CloseNavigationContext = createContext<() => void>(() => {});

/**
 * Closes the mobile navigation drawer; does nothing on desktop. Navigation items that open
 * something over the page, such as Search, call it first, since React Aria buttons stop the
 * click the drawer would otherwise hear.
 */
export const useCloseNavigation = () => useContext(CloseNavigationContext);

const NavigationDrawer = ({
  label,
  openLabel,
  closeLabel,
  isOpen,
  onOpenChange,
  children,
}: {
  label: string;
  openLabel: string;
  closeLabel: string;
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  children: ReactNode;
}) => (
  <ModalFrame
    classNames={{
      overlay: styles.drawerOverlay,
      modal: styles.drawer,
      dialog: styles.drawerDialog,
    }}
    isDismissable
    isOpen={isOpen}
    onOpenChange={onOpenChange}
    trigger={
      <ButtonBase variant="quiet" iconOnly aria-label={openLabel}>
        <IconBase name="menu" />
      </ButtonBase>
    }
  >
    {(close) => (
      <>
        <div className={styles.drawerHeader}>
          <Heading slot="title" className={styles.drawerTitle}>
            {label}
          </Heading>
          <ButtonBase variant="quiet" iconOnly aria-label={closeLabel} onPress={close}>
            <IconBase name="close" />
          </ButtonBase>
        </div>
        {children}
      </>
    )}
  </ModalFrame>
);

/** The compact top bar: the navigation drawer, the current context, and utilities. */
const MobileHeader = ({
  navigationLabel,
  openNavigationLabel,
  closeNavigationLabel,
  contextLabel,
  utility,
  headerRef,
  onHeaderBlur,
  drawerContentRef,
  onDrawerFocusCapture,
  children,
}: {
  navigationLabel: string;
  openNavigationLabel: string;
  closeNavigationLabel: string;
  contextLabel: string;
  utility?: ReactNode;
  headerRef: Ref<HTMLElement>;
  onHeaderBlur: FocusEventHandler<HTMLElement>;
  drawerContentRef: Ref<HTMLDivElement>;
  onDrawerFocusCapture: FocusEventHandler<HTMLDivElement>;
  children: ReactNode;
}) => {
  const [open, setOpen] = useState(false);
  const locationKey = useContext(LocationKeyContext);
  useCloseOnLocationChange(locationKey, open, setOpen);

  const closeAfterLink = (event: MouseEvent) => {
    if (navigatesAway(event)) {
      setOpen(false);
      focusMainAfterRestore();
    }
  };

  return (
    <header ref={headerRef} className={styles.mobileHeader} onBlur={onHeaderBlur}>
      <NavigationDrawer
        label={navigationLabel}
        openLabel={openNavigationLabel}
        closeLabel={closeNavigationLabel}
        isOpen={open}
        onOpenChange={setOpen}
      >
        {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- Clicks bubble from real links, including keyboard activation; this wrapper is not a control. */}
        <div
          ref={drawerContentRef}
          className={styles.drawerContent}
          onClick={closeAfterLink}
          onFocusCapture={onDrawerFocusCapture}
        >
          <CloseNavigationContext value={() => setOpen(false)}>{children}</CloseNavigationContext>
        </div>
      </NavigationDrawer>
      <span className={styles.mobileContext}>{contextLabel}</span>
      {utility}
    </header>
  );
};

/**
 * The application frame: workspace identity, navigation and account in a sidebar, a drawer on
 * narrow screens, beside the page. Apps supply destinations and identity; the shell owns desktop
 * and mobile navigation, the responsive drawer and its focus. Supply translated labels for the
 * navigation, the current context, the skip link and the drawer's open and close buttons. Compose
 * the sidebar from ApplicationContext (workspace identity, above the navigation), the navigation
 * itself (real links, with the current one marked aria-current="page") and ApplicationAccount
 * (below it). Use ApplicationPage inside for the main landmark. Use `companion` for a task that
 * runs alongside the page, such as an assistant, when the person keeps reading the page while
 * using it. Compose a Conversation in its body and a MessageBox in its footer. Compose navigation
 * with ApplicationNavigationButton, ApplicationNavigationGroup and ApplicationDocumentationLink.
 */
export const ApplicationShell = ({
  brand,
  identity,
  contextLabel,
  navigation,
  navigationLabel,
  footer,
  utility,
  skipLabel,
  openNavigationLabel,
  closeNavigationLabel,
  companion,
  locationKey,
  children,
}: {
  /** The home link in the sidebar and the compact header. */
  brand: ReactNode;
  /** Workspace identity above the navigation, usually an ApplicationContext; optional. */
  identity?: ReactNode;
  /** Names the current context in the compact header. */
  contextLabel: string;
  /** Real links; mark the current one aria-current="page". */
  navigation: ReactNode;
  navigationLabel: string;
  /** Account controls and documentation below the navigation, usually ApplicationAccount; optional. */
  footer?: ReactNode;
  /** Utilities that stay available in the compact header, such as the demo guide; optional. */
  utility?: ReactNode;
  skipLabel: string;
  openNavigationLabel: string;
  closeNavigationLabel: string;
  /**
   * A panel beside the page: pushed in from the right at 1400 pixels and wider, a modal sheet
   * below. Closed or absent, the shell renders without it. Supply `label` (its name and visible
   * title), `isOpen`, `onClose`, `closeLabel`, `resizeLabel`, `children` and an optional `footer`
   * that stays in view below the scrolling body. Pushed, the page narrows to make room, a
   * separator resizes the panel between 400 and 560 pixels from the optional `width` (448 by
   * default), and `onWidthChange` reports each committed width; the shell does not save it.
   * Opening moves focus to the element with autoFocus, else to the panel; closing from inside
   * returns focus to the opener. Escape closes it unless a menu or popup inside used it. The
   * content mounts only while the panel is open, so keep drafts and history with the caller.
   * Toasts stay centered on the page beside it.
   */
  companion?: ApplicationCompanion;
  /**
   * Changes with the current location, as for ApplicationPage. When it changes, including on
   * browser Back and Forward, the navigation drawer and the workspace switcher close. The
   * companion panel stays open.
   */
  locationKey?: string;
  children: ReactNode;
}) => {
  const compact = useMediaQuery(compactQuery);
  const {
    trackSidebar,
    trackHeader,
    trackDrawer,
    onSidebarBlur,
    onHeaderBlur,
    onSidebarFocusCapture,
    onDrawerFocusCapture,
  } = useBreakpointNavigationFocus();
  const navigationContent = (
    <>
      <div>
        <div className={styles.brand}>{brand}</div>
        {identity}
      </div>
      <nav aria-label={navigationLabel} className={sidebarStyles.nav}>
        {navigation}
      </nav>
      <div className={sidebarStyles.sidebarBottom}>
        {footer}
        {!compact && utility}
      </div>
    </>
  );

  return (
    <LocationKeyContext value={locationKey}>
      <div className={styles.shell}>
        <a href="#main" className={styles.skip}>
          {skipLabel}
        </a>
        {compact ? (
          <MobileHeader
            navigationLabel={navigationLabel}
            openNavigationLabel={openNavigationLabel}
            closeNavigationLabel={closeNavigationLabel}
            contextLabel={contextLabel}
            utility={utility}
            headerRef={trackHeader}
            onHeaderBlur={onHeaderBlur}
            drawerContentRef={trackDrawer}
            onDrawerFocusCapture={onDrawerFocusCapture}
          >
            {navigationContent}
          </MobileHeader>
        ) : (
          <aside
            ref={trackSidebar}
            className={styles.sidebar}
            onBlur={onSidebarBlur}
            onFocusCapture={onSidebarFocusCapture}
          >
            {navigationContent}
          </aside>
        )}
        <div className={styles.stage}>{children}</div>
        {companion && <CompanionPanel {...companion} />}
      </div>
    </LocationKeyContext>
  );
};
