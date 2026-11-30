import {
  cloneElement,
  useEffect,
  useRef,
  type ComponentProps,
  type KeyboardEvent,
  type RefObject,
} from "react";
import {
  Header,
  Menu,
  MenuItem,
  MenuSection,
  MenuTrigger,
  Pressable,
} from "react-aria-components/Menu";
import { Popover } from "react-aria-components/Popover";

import rowStyles from "../../foundations/list-row.module.css";
import { popoverOffset, popoverScroller, popoverSurface } from "../../foundations/popover";
import { IconBase, type IconName } from "../icon/icon-base";
import { Tooltip } from "../tooltip/tooltip";
import styles from "./action-menu.module.css";

// React Aria opens the macOS keyboard context menu asynchronously. Prevent a
// real link's native Enter navigation before that platform fallback can run.
const keepContextMenuOnLink = (event: KeyboardEvent) => {
  if (event.ctrlKey && event.key === "Enter" && navigator.platform.includes("Mac")) {
    event.preventDefault();
  }
};

const ContextTrigger = ({ trigger }: { trigger: ComponentProps<typeof Pressable>["children"] }) => (
  <Pressable>
    {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- cloneElement widens the element type constructor beyond Pressable's string element type.
      cloneElement(trigger, {
        onKeyDown: (event) => {
          keepContextMenuOnLink(event);
          trigger.props.onKeyDown?.(event);
        },
      }) as typeof trigger
    }
  </Pressable>
);

const MenuFocusGuard = ({ menuRef }: { menuRef: RefObject<HTMLDivElement | null> }) => {
  useEffect(() => {
    const ensureFocus = () => {
      const menu = menuRef.current;

      if (!menu) {
        return;
      }

      const container = menu.closest('[role="dialog"]') ?? menu;

      if (!container.contains(document.activeElement)) {
        menu.focus({ preventScroll: true });
      }
    };

    ensureFocus();
    const frame = requestAnimationFrame(ensureFocus);
    return () => cancelAnimationFrame(frame);
  }, [menuRef]);

  return null;
};

type ActionItem = { id: string; label: string; icon?: IconName };

const renderMenuItem = (item: ActionItem) => (
  <MenuItem id={item.id} key={item.id} textValue={item.label} className={rowStyles.row}>
    {item.icon && (
      <span className={rowStyles.leading}>
        <IconBase name={item.icon} />
      </span>
    )}
    <span className={rowStyles.copy}>{item.label}</span>
  </MenuItem>
);

/**
 * A menu of secondary commands behind a trigger. Use ActionMenu for secondary commands; keep
 * important actions in visibly labeled buttons. Items invoke callbacks. Use real links for
 * destinations and Select for field values. Supply `label` (the menu's accessible name),
 * `trigger` (usually a quiet, icon-only Button with an aria-label such as "More actions"),
 * `items` and `onAction(id)`. Each item is `{ id, label, icon? }`. Write item labels as verbs
 * naming the outcome, in sentence case, such as "Copy link" or "Discard draft". The menu is the
 * shared popover surface, 6px from its trigger, and its items share the list-row hover and focus
 * treatment. Enter or Space on the trigger opens the menu and focuses the first item; Escape closes
 * it and returns focus to the trigger. See [control
 * selection](?path=/docs/overview--docs#choose-controls-by-outcome) for the related patterns.
 */
export const ActionMenu = ({
  label,
  trigger,
  items,
  section,
  onAction,
  activation = "press",
  tooltip,
}: {
  label: string;
  trigger: ComponentProps<typeof Pressable>["children"];
  /**
   * press (the default) opens below the trigger, aligned to its end. contextMenu wraps a real link:
   * it preserves the link's normal navigation and opens on right-click or long-press, at the
   * pointer with no gap; pair it with `tooltip` to hint that the menu exists.
   */
  activation?: "press" | "contextMenu";
  /** Hints that a contextMenu activation exists. */
  tooltip?: string;
  /** Give every item an icon or none, so labels stay aligned. */
  items: readonly ActionItem[];
  /** A labelled group of further items after `items`, with the same `{ id, label, icon? }` shape. */
  section?: { label: string; items: readonly ActionItem[] };
  onAction: (id: string) => void;
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  return (
    <MenuTrigger trigger={activation}>
      {activation === "contextMenu" ? (
        tooltip ? (
          <Tooltip content={tooltip}>
            <ContextTrigger trigger={trigger} />
          </Tooltip>
        ) : (
          <ContextTrigger trigger={trigger} />
        )
      ) : (
        trigger
      )}
      <Popover
        placement={activation === "contextMenu" ? undefined : "bottom end"}
        // A context menu opens at the pointer, so there is no trigger edge to keep clear of.
        offset={activation === "contextMenu" ? 0 : popoverOffset}
        className={`${popoverSurface} ${styles.popover}`}
      >
        <MenuFocusGuard menuRef={menuRef} />
        <Menu
          ref={menuRef}
          aria-label={label}
          className={popoverScroller}
          onAction={(key) => onAction(String(key))}
        >
          {items.map(renderMenuItem)}
          {section && section.items.length > 0 && (
            <MenuSection>
              <Header className={styles.sectionLabel}>{section.label}</Header>
              {section.items.map(renderMenuItem)}
            </MenuSection>
          )}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
};
