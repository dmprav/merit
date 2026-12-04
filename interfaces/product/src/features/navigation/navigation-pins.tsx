import { Link, type LinkOptions } from "@tanstack/react-router";
import { type ComponentProps } from "react";
import { useTranslation } from "react-i18next";

import type { NavigationPin, NavigationPinChange, NavigationTarget } from "@merit/grantmaking/api";
import { ActionMenu } from "@merit/ui/action-menu";
import {
  ApplicationNavigationList,
  ApplicationNavigationRow,
} from "@merit/ui/application-navigation";
import { Button } from "@merit/ui/button";
import { Icon } from "@merit/ui/icon";
import { Tooltip } from "@merit/ui/tooltip";

import { resourceRef } from "../grantmaking/contracts/resource-url";
import styles from "./navigation.module.css";

/** Each pin repeats its collection's sidebar icon, so a mixed list stays scannable. */
const PIN_ICONS = { round: "layers", application: "document", review: "edit" } as const;

const pinLocation = (pin: NavigationPin): LinkOptions => {
  const workspaceSlug = pin.workspaceSlug ?? "";
  if (pin.target.kind === "review") {
    return {
      to: "/app/$workspaceSlug/work/$assignmentId",
      params: { workspaceSlug, assignmentId: pin.target.id },
    };
  }
  return pin.target.kind === "round"
    ? {
        to: "/app/$workspaceSlug/rounds/$roundRef",
        params: { workspaceSlug, roundRef: resourceRef(pin.title, pin.target.id) },
      }
    : {
        to: "/app/$workspaceSlug/applications/$applicationRef",
        params: { workspaceSlug, applicationRef: resourceRef(pin.title, pin.target.id) },
        search: { from: "applications" },
      };
};

type PinChange = (input: NavigationPinChange) => Promise<void>;

const PinMenu = ({
  pin,
  previousTarget,
  nextTarget,
  canMoveDown,
  change,
  trigger,
  tooltip,
}: {
  pin: NavigationPin;
  previousTarget: NavigationTarget | null;
  nextTarget: NavigationTarget | null;
  canMoveDown: boolean;
  change: PinChange;
  trigger: ComponentProps<typeof ActionMenu>["trigger"];
  tooltip?: string;
}) => {
  const { t } = useTranslation("web");
  return (
    <ActionMenu
      label={t("pins.reorder", { title: pin.title })}
      trigger={trigger}
      activation="contextMenu"
      tooltip={tooltip}
      items={[
        ...(previousTarget ? [{ id: "up", label: t("pins.up"), icon: "ascending" as const }] : []),
        ...(canMoveDown
          ? [{ id: "down", label: t("pins.down"), icon: "descending" as const }]
          : []),
        { id: "unpin", label: t("pins.unpin"), icon: "pin" as const },
      ]}
      onAction={(action) =>
        void change(
          action === "unpin"
            ? { action: "unpin", target: pin.target }
            : {
                action: "move",
                target: pin.target,
                before: action === "up" ? previousTarget : nextTarget,
              },
        )
      }
    />
  );
};

const PinRow = ({
  pin,
  previousTarget,
  nextTarget,
  canMoveDown,
  canReorder,
  busy,
  change,
  current,
}: {
  pin: NavigationPin;
  previousTarget: NavigationTarget | null;
  nextTarget: NavigationTarget | null;
  canMoveDown: boolean;
  canReorder: boolean;
  busy: boolean;
  change: PinChange;
  current: boolean;
}) => {
  const { t } = useTranslation("web");
  const hint = pin.context ? `${pin.title}, ${pin.context}` : pin.title;
  const link = (
    <Link
      {...pinLocation(pin)}
      data-pin-id={pin.target.id}
      aria-current={current ? "page" : undefined}
      activeOptions={{ includeSearch: false }}
      aria-label={pin.context ? `${pin.title} ${pin.context}` : pin.title}
    >
      <Icon name={PIN_ICONS[pin.target.kind]} />
      <span className={styles.pinLabel}>{pin.title}</span>
    </Link>
  );
  return (
    <ApplicationNavigationRow
      reorderKey={pin.target.id}
      action={
        <Tooltip content={t("pins.unpin")}>
          <Button
            variant="quiet"
            iconOnly
            aria-label={t("pins.unpinName", { title: pin.title })}
            aria-disabled={busy || undefined}
            onPress={() => void change({ action: "unpin", target: pin.target })}
          >
            <Icon name="close" />
          </Button>
        </Tooltip>
      }
    >
      {canReorder ? (
        <PinMenu
          pin={pin}
          previousTarget={previousTarget}
          nextTarget={nextTarget}
          canMoveDown={canMoveDown}
          change={change}
          trigger={link}
          tooltip={hint}
        />
      ) : (
        <Tooltip customTrigger content={hint}>
          {link}
        </Tooltip>
      )}
    </ApplicationNavigationRow>
  );
};

/** One kind's pins in their own saved order; moves stay within the list. */
export const PinGroup = ({
  kind,
  pins,
  currentPin,
  busy,
  change,
}: {
  kind: NavigationTarget["kind"];
  pins: NavigationPin[];
  currentPin?: NavigationPin;
  busy: boolean;
  change: (input: NavigationPinChange, group: NavigationPin[]) => Promise<void>;
}) => {
  const { t } = useTranslation("web");

  return (
    <ApplicationNavigationList
      aria-label={t(`pins.pinned_${kind}`)}
      isDisabled={busy || pins.length < 2}
      onMove={(id, target, position) => {
        const pin = pins.find((item) => item.target.id === id);
        const targetIndex = pins.findIndex((item) => item.target.id === target);
        if (!pin || targetIndex < 0) {
          return;
        }
        const before = position === "before" ? pins[targetIndex] : pins[targetIndex + 1];
        void change({ action: "move", target: pin.target, before: before?.target ?? null }, pins);
      }}
    >
      {pins.map((pin, index) => (
        <PinRow
          key={pin.target.id}
          pin={pin}
          previousTarget={pins[index - 1]?.target ?? null}
          nextTarget={pins[index + 2]?.target ?? null}
          canMoveDown={index < pins.length - 1}
          canReorder={pins.length > 1}
          current={pin === currentPin}
          busy={busy}
          change={(input) => change(input, pins)}
        />
      ))}
    </ApplicationNavigationList>
  );
};
