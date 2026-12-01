import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type MouseEvent,
  type Ref,
} from "react";
import { Dialog, DialogTrigger, Heading } from "react-aria-components/Dialog";
import { Popover } from "react-aria-components/Popover";

import { ActionMenu } from "../../components/action-menu/action-menu";
import { Breadcrumbs } from "../../components/breadcrumbs/breadcrumbs";
import { ButtonBase } from "../../components/button/button-base";
import { ModalFrame } from "../../components/dialog/modal-frame";
import { IconBase, type IconName } from "../../components/icon/icon-base";
import { Notice } from "../../components/notice/notice";
import {
  popoverContainerPadding,
  popoverOffset,
  popoverScroller,
  popoverSurface,
} from "../../foundations/popover";
import { PersonIdentity } from "../person-identity/person-identity";
import styles from "./application-shell.module.css";
import { CompanionPanel, type ApplicationCompanion } from "./companion-panel";

const compactQuery = "(max-width: 600px)";

const subscribeViewport = (onChange: () => void) => {
  const media = window.matchMedia(compactQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
};

const isCompactViewport = () => window.matchMedia(compactQuery).matches;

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

const LocationKeyContext = createContext<string | undefined>(undefined);

/** Navigation owns focus once a closing popup's focus scope has restored its trigger. */
const focusMainAfterRestore = () =>
  requestAnimationFrame(() => document.getElementById("main")?.focus({ preventScroll: true }));

/** Closes an open popup when the location changes, such as on browser Back or Forward. */
const useCloseOnLocationChange = (
  locationKey: string | undefined,
  open: boolean,
  setOpen: (open: boolean) => void,
) => {
  const closeIfOpen = useEffectEvent(() => {
    if (open) {
      setOpen(false);
      focusMainAfterRestore();
    }
  });
  useEffect(() => closeIfOpen(), [locationKey]);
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
  compact,
  navigationLabel,
  openNavigationLabel,
  closeNavigationLabel,
  contextLabel,
  utility,
  children,
}: {
  compact: boolean;
  navigationLabel: string;
  openNavigationLabel: string;
  closeNavigationLabel: string;
  contextLabel: string;
  utility?: ReactNode;
  children: ReactNode;
}) => {
  const [open, setOpen] = useState(false);
  const locationKey = useContext(LocationKeyContext);
  useCloseOnLocationChange(locationKey, open, setOpen);

  useEffect(() => {
    if (!compact) {
      setOpen(false);
    }
  }, [compact]);

  const closeAfterLink = (event: MouseEvent) => {
    if (navigatesAway(event)) {
      setOpen(false);
      focusMainAfterRestore();
    }
  };

  return (
    <header className={styles.mobileHeader}>
      {compact && (
        <NavigationDrawer
          label={navigationLabel}
          openLabel={openNavigationLabel}
          closeLabel={closeNavigationLabel}
          isOpen={open}
          onOpenChange={setOpen}
        >
          {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- Clicks bubble from real links, including keyboard activation; this wrapper is not a control. */}
          <div className={styles.drawerContent} onClick={closeAfterLink}>
            <CloseNavigationContext value={() => setOpen(false)}>{children}</CloseNavigationContext>
          </div>
        </NavigationDrawer>
      )}
      <span className={styles.mobileContext}>{contextLabel}</span>
      {compact && utility}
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
  const compact = useSyncExternalStore(subscribeViewport, isCompactViewport, () => false);
  const navigationContent = (
    <>
      <div>
        <div className={styles.brand}>{brand}</div>
        {identity}
      </div>
      <nav aria-label={navigationLabel} className={styles.nav}>
        {navigation}
      </nav>
      <div className={styles.sidebarBottom}>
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
        <MobileHeader
          compact={compact}
          navigationLabel={navigationLabel}
          openNavigationLabel={openNavigationLabel}
          closeNavigationLabel={closeNavigationLabel}
          contextLabel={contextLabel}
          utility={utility}
        >
          {navigationContent}
        </MobileHeader>
        {!compact && <aside className={styles.sidebar}>{navigationContent}</aside>}
        <div className={styles.stage}>{children}</div>
        {companion && <CompanionPanel {...companion} />}
      </div>
    </LocationKeyContext>
  );
};

const ContextIdentity = ({ name }: { name: string }) => (
  <>
    <span
      className={styles.workspaceAvatar}
      aria-hidden="true"
      data-initials={name
        .split(" ")
        .map((part) => part[0])
        .slice(0, 2)
        .join("")}
    />
    <span className={styles.workspaceCopy} title={name}>
      {name}
    </span>
  </>
);

/** Content for a real workspace link. Set aria-current on the link to mark the active workspace. */
export const ApplicationContextOption = ({ name }: { name: string }) => (
  <>
    <ContextIdentity name={name} />
    <IconBase name="check" className={styles.contextCheck} />
  </>
);

/** Context links outside the switcher, such as a page for choosing where to work; supply list items. */
export const ApplicationContextLinks = ({ children }: { children: ReactNode }) => (
  <ul className={styles.contextLinks}>{children}</ul>
);

/**
 * Keep the current work context in the same position, with real links for switching. It shows the
 * workspace (`name`, `label`). Pass real links containing ApplicationContextOption to make it a
 * switcher, marking the current link with aria-current to show its selection and checkmark; the
 * compact popup keeps long names readable and supports Tab, Escape and outside dismissal. A
 * single workspace stays static.
 */
export const ApplicationContext = ({
  name,
  label,
  children,
}: {
  name: string;
  label: string;
  children?: ReactNode;
}) => {
  const [open, setOpen] = useState(false);
  const compact = useSyncExternalStore(subscribeViewport, isCompactViewport, () => false);
  const locationKey = useContext(LocationKeyContext);
  useCloseOnLocationChange(locationKey, open, setOpen);

  return children ? (
    <DialogTrigger isOpen={open} onOpenChange={setOpen}>
      <ButtonBase
        variant="quiet"
        className={styles.contextTrigger}
        aria-label={`${name}: ${label}`}
      >
        <ContextIdentity name={name} />
        <IconBase name="down" />
      </ButtonBase>
      <Popover
        className={`${popoverSurface} ${styles.contextPopover}`}
        placement="bottom start"
        offset={popoverOffset}
        containerPadding={popoverContainerPadding}
        isNonModal={!compact}
      >
        <Dialog aria-label={label} className={popoverScroller}>
          {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- Clicks bubble from real links, including keyboard activation; this wrapper is not a control. */}
          <div
            className={styles.contextLinks}
            onClick={(event) => {
              const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
              if (
                link &&
                event.button === 0 &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.shiftKey &&
                !event.altKey &&
                link.getAttribute("target") !== "_blank"
              ) {
                setOpen(false);
              }
            }}
          >
            {children}
          </div>
        </Dialog>
      </Popover>
    </DialogTrigger>
  ) : (
    <div className={styles.workspace}>
      <ContextIdentity name={name} />
    </div>
  );
};

/** A later group of destinations, separated from the primary ones, with an optional label. */
export const ApplicationNavigationGroup = ({
  label,
  children,
}: {
  label?: string;
  children: ReactNode;
}) => (
  <div className={styles.navigationGroup}>
    {label && <div className={styles.navigationGroupLabel}>{label}</div>}
    {children}
  </div>
);

/**
 * A navigation command beside the destinations, such as opening search, with an optional shortcut
 * hint. Call useCloseNavigation first when it opens something over the page.
 */
export const ApplicationNavigationButton = ({
  icon,
  label,
  shortcut,
  onPress,
  ref,
}: {
  icon: IconName;
  label: string;
  /** Shown on hover and keyboard focus with a fine pointer; also set aria-keyshortcuts on the button. */
  shortcut?: string;
  onPress: () => void;
  ref?: Ref<HTMLButtonElement>;
}) => (
  <ButtonBase variant="quiet" className={styles.navigationItem} onPress={onPress} ref={ref}>
    <IconBase name={icon} />
    <span className={styles.navigationLabel}>{label}</span>
    {shortcut && (
      <kbd className={styles.navigationShortcut} aria-hidden="true">
        {shortcut}
      </kbd>
    )}
  </ButtonBase>
);

/** The shell footer's link to documentation, which opens in a new tab; `newTabLabel` announces that. */
export const ApplicationDocumentationLink = ({
  href,
  label,
  newTabLabel,
}: {
  href: string;
  label: string;
  /** Accessible name announcing that the link opens a new tab. */
  newTabLabel: string;
}) => (
  <a
    href={href}
    target="_blank"
    rel="noopener noreferrer"
    className={styles.documentationLink}
    aria-label={newTabLabel}
  >
    {label}
  </a>
);

/**
 * Identity stays stable while loading: `name: null` shows `loadingLabel`. Only real sessions supply
 * a sign-out action, and a failed sign-out shows its error message beside the account.
 */
export const ApplicationAccount = ({
  name,
  loadingLabel,
  menuLabel,
  signOut,
}: {
  name: string | null;
  loadingLabel: string;
  menuLabel: string;
  signOut?: {
    label: string;
    pendingLabel: string;
    errorMessage: string;
    run: () => Promise<unknown>;
  };
}) => {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const submitting = useRef(false);
  const identity = name ? (
    <PersonIdentity name={name} />
  ) : (
    <span className={styles.accountLoading}>{loadingLabel}</span>
  );

  return (
    <div className={styles.account}>
      {name && signOut ? (
        <ActionMenu
          label={menuLabel}
          trigger={
            <ButtonBase
              variant="quiet"
              className={styles.accountTrigger}
              aria-label={`${name}: ${menuLabel}`}
              isPending={pending}
            >
              {pending ? signOut.pendingLabel : identity}
              <IconBase name="down" />
            </ButtonBase>
          }
          items={[{ id: "sign-out", label: signOut.label }]}
          onAction={async () => {
            if (submitting.current) {
              return;
            }

            submitting.current = true;
            setPending(true);
            setFailed(false);

            try {
              await signOut.run();
            } catch {
              setFailed(true);
            }

            setPending(false);
            submitting.current = false;
          }}
        />
      ) : (
        <div className={styles.accountIdentity}>{identity}</div>
      )}
      {failed && signOut && (
        <Notice tone="danger" role="alert">
          {signOut.errorMessage}
        </Notice>
      )}
    </div>
  );
};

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
    <div className={styles.recovery}>
      <header className={styles.recoveryHeader}>
        <div className={styles.recoveryReturn}>{returnLink}</div>
        <div className={styles.recoveryAccount}>{account}</div>
      </header>
      <main id="main" ref={main} tabIndex={-1} className={styles.recoveryContent}>
        <div className={styles.recoveryBrand} aria-hidden="true">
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
    <div className={styles.standalone}>
      <header className={styles.standaloneHeader}>
        <span className={styles.standaloneBrand}>{brand}</span>
      </header>
      <main id="main" ref={main} tabIndex={-1} className={styles.standaloneContent}>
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
