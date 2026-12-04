import {
  useContext,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type Ref,
} from "react";
import { Dialog, DialogTrigger } from "react-aria-components/Dialog";
import { Popover } from "react-aria-components/Popover";

import { ActionMenu } from "../../components/action-menu/action-menu";
import { ButtonBase } from "../../components/button/button-base";
import { IconBase, type IconName } from "../../components/icon/icon-base";
import { Notice } from "../../components/notice/notice";
import {
  popoverContainerPadding,
  popoverOffset,
  popoverScroller,
  popoverSurface,
} from "../../foundations/popover";
import { PersonIdentity } from "../person-identity/person-identity";
import styles from "./application-sidebar.module.css";
import {
  subscribeViewport,
  isCompactViewport,
  LocationKeyContext,
  useCloseOnLocationChange,
} from "./navigation-state";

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
