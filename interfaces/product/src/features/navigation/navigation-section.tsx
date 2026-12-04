import { Link, useLocation, useRouter, type LinkOptions } from "@tanstack/react-router";
import { useContext, useEffect, useRef, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";

import type { NavigationPin, NavigationPinChange, NavigationTarget } from "@merit/grantmaking/api";
import { Button } from "@merit/ui/button";
import { Disclosure } from "@merit/ui/disclosure";
import { Icon } from "@merit/ui/icon";
import { Notice } from "@merit/ui/notice";

import { NavigationPinsContext, type NavigationPinsState } from "./context";
import { PinGroup } from "./navigation-pins";
import styles from "./navigation.module.css";

const PIN_SEGMENTS = { review: "work", round: "rounds", application: "applications" };

/** The pin for the current page, when that page is pinned. */
const useCurrentPin = (pins: NavigationPin[]) => {
  const pathname = useLocation({ select: (location) => location.pathname });
  return pins.find(
    (pin) =>
      pathname.includes(`/${PIN_SEGMENTS[pin.target.kind]}/`) &&
      pathname.replace(/\/$/, "").endsWith(pin.target.id),
  );
};

type NavigationSectionProps = {
  title: string;
  kind: NavigationTarget["kind"];
  workspaceSlug?: string;
  location: LinkOptions;
  icon: ComponentProps<typeof Icon>["name"];
};

/**
 * A collection destination. When the current page is pinned, the Pinned section marks it
 * instead, so only one sidebar entry is current.
 */
export const NavigationSection = ({
  title,
  kind,
  workspaceSlug,
  location,
  icon,
}: NavigationSectionProps) => {
  const state = useContext(NavigationPinsContext);
  const currentPin = useCurrentPin(
    state?.pins.filter((pin) => pin.target.kind === kind && pin.workspaceSlug === workspaceSlug) ??
      [],
  );
  return (
    <section aria-label={title} className={styles.section}>
      <Link
        {...location}
        data-pin-collection={kind}
        activeOptions={{ exact: Boolean(currentPin), includeSearch: false }}
      >
        <Icon name={icon} />
        {title}
      </Link>
    </section>
  );
};

/** After a pin is removed, move focus to a neighbouring pin or, failing that, its collection. */
const restorePinFocus = (
  input: NavigationPinChange,
  pins: NavigationPin[],
  active: Element | null,
  row: HTMLElement | null | undefined,
  isCurrent: () => boolean,
) => {
  if (input.action !== "unpin") {
    return;
  }
  const index = pins.findIndex((pin) => pin.target.id === input.target.id);
  const neighbour = pins[index + 1] ?? pins[index - 1];
  requestAnimationFrame(() => {
    if (!isCurrent()) {
      return;
    }
    const current = document.activeElement;
    const control = neighbour
      ? document.querySelector<HTMLElement>(`a[data-pin-id="${neighbour.target.id}"]`)
      : document.querySelector<HTMLElement>(`a[data-pin-collection="${input.target.kind}"]`);
    // Removing the focused row leaves focus on the body or the containing navigation drawer.
    const fallback = control?.closest('[role="dialog"]') ?? document.body;
    if (
      current === active ||
      row?.contains(current) ||
      current === document.body ||
      current === fallback
    ) {
      control?.focus();
    }
  });
};

/** Saves a pin change for the current page; navigation invalidates its feedback and focus. */
const usePinChange = (state: NavigationPinsState | null) => {
  const [failed, setFailed] = useState(false);
  const submitting = useRef(false);
  const interaction = useRef(0);
  const router = useRouter();

  useEffect(() => {
    const unsubscribe = router.subscribe("onBeforeNavigate", ({ hrefChanged }) => {
      if (hrefChanged) {
        interaction.current += 1;
        setFailed(false);
      }
    });

    return () => {
      unsubscribe();
      interaction.current += 1;
    };
  }, [router]);

  const change = async (input: NavigationPinChange, group: NavigationPin[]) => {
    if (!state || state.busy || submitting.current) {
      return;
    }

    submitting.current = true;
    setFailed(false);

    const version = ++interaction.current;

    const isCurrent = () => version === interaction.current;

    const active = document.activeElement;
    const row = document.querySelector(`a[data-pin-id="${input.target.id}"]`)?.closest("li");
    const saved = await state.change(input);
    submitting.current = false;
    if (!isCurrent()) {
      return;
    }

    if (!saved) {
      setFailed(true);
      return;
    }

    restorePinFocus(input, group, active, row, isCurrent);
  };

  return { failed, change };
};

/**
 * The workspace's pins in one collapsible section near the top of the sidebar. Pins keep the
 * domain's ordering: each kind (funding rounds, applications, review assignments) is its own
 * saved order, so each is its own list and moves stay within it. The sidebar scrolls when the
 * section is long.
 */
export const PinnedSection = ({
  workspaceSlug,
  kinds,
}: {
  workspaceSlug: string;
  /** Kinds this person can open in the workspace. */
  kinds: readonly NavigationTarget["kind"][];
}) => {
  const state = useContext(NavigationPinsContext);
  const { t } = useTranslation("web");
  const { failed, change } = usePinChange(state);
  const pins =
    state?.pins.filter(
      (pin) => pin.workspaceSlug === workspaceSlug && kinds.includes(pin.target.kind),
    ) ?? [];
  const currentPin = useCurrentPin(pins);

  if (!state || pins.length === 0) {
    return null;
  }

  return (
    <div className={styles.pinned}>
      <Disclosure
        title={t("pins.section")}
        count={pins.length}
        headingLevel={2}
        indent={false}
        defaultExpanded
      >
        <div className={styles.pinList}>
          {kinds.map((kind) => {
            const group = pins.filter((pin) => pin.target.kind === kind);
            return (
              group.length > 0 && (
                <PinGroup
                  key={kind}
                  kind={kind}
                  pins={group}
                  currentPin={currentPin}
                  busy={state.busy}
                  change={change}
                />
              )
            );
          })}
        </div>
        {failed && (
          <div className={styles.error}>
            <Notice tone="danger" appearance="inline" role="alert">
              {t("pins.saveError")}
            </Notice>
          </div>
        )}
      </Disclosure>
    </div>
  );
};

export const NavigationPinsStatus = () => {
  const state = useContext(NavigationPinsContext);
  const { t } = useTranslation("web");
  if (!state?.unavailable) {
    return null;
  }
  return (
    <div className={styles.error}>
      <Notice
        tone="danger"
        appearance="inline"
        role="status"
        actions={
          <Button variant="quiet" onPress={state.retry}>
            {t("pins.retry")}
          </Button>
        }
      >
        {t("pins.loadError")}
      </Notice>
    </div>
  );
};
