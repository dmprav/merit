import { useState } from "react";
import { Button as RowButton } from "react-aria-components/Button";
import { ListBox, ListBoxItem } from "react-aria-components/ListBox";
import { Input, TextField } from "react-aria-components/TextField";

import { Icon } from "../../components/icon/icon";
import type { IconName } from "../../components/icon/icon-base";
import rowStyles from "../../foundations/list-row.module.css";
import { popoverScroller } from "../../foundations/popover";
import searchStyles from "../../foundations/popover-search.module.css";
import scrollStyles from "../../foundations/scroll-area.module.css";
import styles from "./choice-list.module.css";

/**
 * A searchable single choice for pickers: the search sits in the picker's own header, separated
 * from results by a divider, and each result uses the shared list row with a trailing check.
 * Commands such as adding a missing choice follow the results as in Select, with a leading icon.
 * Present it inside a PickerPopover (or PopoverDialog) opened from a PropertyButton with
 * action="choose"; the popover keeps an accessible name without repeating the field label as a
 * heading. Supply `items` as `{ id, label, description?, isDisabled? }`: descriptions show beneath
 * the label in muted text, search matches label and description, and `isDisabled` marks an
 * individual item unavailable. Supply `label` (names the list), `searchLabel` (names the search and
 * shows as its placeholder) and `emptyLabel` (shown when nothing matches). Supply `selectedKey` for
 * the current value. Selection calls `onChoose(id)` and commits through the owning workflow, which
 * closes the picker. Set isDisabled while a choice is saving. The search takes focus on open. Use
 * DateChoice for dates and CollectionFilter for filtering a collection.
 */
export const ChoiceList = ({
  label,
  searchLabel,
  emptyLabel,
  items,
  selectedKey,
  onChoose,
  actions,
  isDisabled = false,
}: {
  label: string;
  /** Names the search and shows as its placeholder. */
  searchLabel: string;
  emptyLabel: string;
  items: readonly { id: string; label: string; description?: string; isDisabled?: boolean }[];
  selectedKey: string | null;
  onChoose: (id: string) => void;
  actions?: readonly { id: string; label: string; icon: IconName; onAction: () => void }[];
  isDisabled?: boolean;
}) => {
  const [search, setSearch] = useState("");
  const shown = items.filter((item) =>
    `${item.label} ${item.description ?? ""}`
      .toLocaleLowerCase()
      .includes(search.trim().toLocaleLowerCase()),
  );

  return (
    <div className={styles.picker} data-list-content>
      <TextField
        aria-label={searchLabel}
        data-choice-search
        value={search}
        onChange={setSearch}
        autoFocus
        isDisabled={isDisabled}
        className={searchStyles.search}
      >
        <Icon name="search" />
        <Input className={searchStyles.input} placeholder={searchLabel} />
      </TextField>
      <ListBox
        aria-label={label}
        selectionMode="single"
        selectionBehavior="toggle"
        selectedKeys={
          shown.some((item) => item.id === selectedKey) && selectedKey ? [selectedKey] : []
        }
        disallowEmptySelection
        onSelectionChange={(keys) => {
          if (keys === "all" || isDisabled) {
            return;
          }

          const chosen = keys.values().next().value;
          if (chosen !== undefined) {
            onChoose(String(chosen));
          }
        }}
        disabledKeys={items.filter((item) => isDisabled || item.isDisabled).map((item) => item.id)}
        className={`${popoverScroller} ${styles.options}`}
        items={shown}
        renderEmptyState={() => <span className={styles.empty}>{emptyLabel}</span>}
      >
        {(item) => (
          <ListBoxItem id={item.id} textValue={item.label} className={rowStyles.row}>
            <span className={rowStyles.copy}>
              <span>{item.label}</span>
              {item.description && (
                <span className={rowStyles.description}>{item.description}</span>
              )}
            </span>
            <span className={rowStyles.trailing}>
              {item.id === selectedKey && <Icon name="check" />}
            </span>
          </ListBoxItem>
        )}
      </ListBox>
      {actions && actions.length > 0 && (
        <div className={`${rowStyles.actionGroup} ${scrollStyles.dividerUntilEnd}`}>
          {actions.map((action) => (
            <RowButton
              key={action.id}
              className={rowStyles.row}
              isDisabled={isDisabled}
              onPress={action.onAction}
            >
              <span className={rowStyles.leading}>
                <Icon name={action.icon} />
              </span>
              <span className={rowStyles.copy}>{action.label}</span>
            </RowButton>
          ))}
        </div>
      )}
    </div>
  );
};
