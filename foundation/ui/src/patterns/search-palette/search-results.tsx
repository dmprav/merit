import {
  useEffectEvent,
  useEffect,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import {
  Header,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  type ListBoxRenderProps,
} from "react-aria-components/ListBox";

import { IconBase } from "../../components/icon/icon-base";
import styles from "./search-palette.module.css";

/** The row's DOM props, for the router's link component to render as the real link. */
export type SearchPaletteLinkProps = ComponentProps<"a"> & { href: string };

/**
 * One row of results: `id`, `textValue` (the row as plain text), `title`, and optional `detail`,
 * `label` and `icon`. A row is either a navigation link, with `href` and `renderLink` (the router's
 * link component), or a command with `onAction`. Mark an item availableWhileBusy when it answers
 * the current input even while other results are loading.
 */
export type SearchPaletteItem = {
  id: string;
  /** The row as plain text, for assistive technology. */
  textValue: string;
  /** This item answers the current input even while other results are loading. */
  availableWhileBusy?: boolean;
  icon?: ComponentProps<typeof IconBase>["name"];
  title: ReactNode;
  /** A quieter second line. */
  detail?: ReactNode;
  /** A short state beside the title. */
  label?: ReactNode;
} & (
  | { href: string; renderLink: (props: SearchPaletteLinkProps) => ReactElement; onAction?: never }
  | { href?: never; renderLink?: never; onAction: () => void }
);

/**
 * A group of rows with an `id`, its `items` and an optional `heading` with a `note`, such as
 * "Showing 3 of 43 applications. Type more to narrow.". A group without a heading has no note.
 */
export type SearchPaletteGroup = {
  id: string;
  items: readonly SearchPaletteItem[];
} & (
  | {
      heading: string;
      /** A non-interactive line below the named group, such as how many matches are not shown. */
      note?: string;
    }
  | { heading?: never; note?: never }
);

export type SearchPaletteProps = {
  /** Names the search field. */
  label: string;
  placeholder?: string;
  /** Names the list of results. */
  resultsLabel: string;
  /** The longest text the field accepts. */
  maxLength?: number;
  value: string;
  onValueChange: (value: string) => void;
  groups: readonly SearchPaletteGroup[];
  /** Results are being replaced; previous rows stay visible but disabled unless current. */
  busy?: boolean;
  /** Guidance, an empty result, or a failure shown instead of the results, such as a compact `StateMessage`. */
  message?: ReactNode;
  /** Recovery or truncation feedback alongside usable results. */
  feedback?: ReactNode;
  keyboardHelp?: { navigate: string; open: string; close: string };
  /** Spoken politely when it changes; `announcementId` makes repeated text count as new. */
  announcement: string;
  announcementId: string | number;
  /** Identifies the settled results shown; the top match is highlighted again whenever it changes. */
  resultsId?: string | number;
  /** Receives the search field so a caller can focus it. */
  inputRef?: Ref<HTMLInputElement>;
  /** A row was opened in this tab: not by a modifier-click, which opens a new tab. */
  onOpen?: (item: SearchPaletteItem) => void;
  /** Escape was pressed; when given, it dismisses even with text in the field instead of clearing it. */
  onEscape?: () => void;
};

const SearchItem = ({
  item,
  onOpen,
  busy,
}: {
  item: SearchPaletteItem;
  onOpen?: (item: SearchPaletteItem) => void;
  busy: boolean;
}) => {
  const renderLink = !(busy && !item.availableWhileBusy) ? item.renderLink : undefined;
  return (
    <ListBoxItem
      id={item.id}
      textValue={item.textValue}
      href={busy && !item.availableWhileBusy ? undefined : item.href}
      isDisabled={busy && !item.availableWhileBusy}
      render={
        renderLink
          ? (props) =>
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- ListBoxItem sets href when item.href is provided, while its render type widens props to div/a.
              renderLink(props as SearchPaletteLinkProps)
          : undefined
      }
      onPress={(event) => {
        if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
          onOpen?.(item);
          item.onAction?.();
        }
      }}
      className={styles.option}
    >
      {item.icon && <IconBase name={item.icon} className={styles.rowIcon} />}
      <span className={styles.content}>
        <span className={styles.primary}>
          <span className={styles.title}>{item.title}</span>
          {item.label && <span className={styles.label}>{item.label}</span>}
        </span>
        {item.detail && <span className={styles.detail}>{item.detail}</span>}
      </span>
    </ListBoxItem>
  );
};

const SearchGroup = ({
  group,
  onOpen,
  busy,
}: {
  group: SearchPaletteGroup;
  onOpen?: (item: SearchPaletteItem) => void;
  busy: boolean;
}) => (
  <ListBoxSection id={group.id} className={styles.group}>
    <Header className={styles.header}>
      <span className={styles.heading}>{group.heading}</span>
      {group.note && <span className={styles.note}>{group.note}</span>}
    </Header>
    {group.items.map((item) => (
      <SearchItem key={item.id} item={item} onOpen={onOpen} busy={busy} />
    ))}
  </ListBoxSection>
);

/** Reset virtual focus without replacing the DOM nodes that own an in-progress press. */
const ResultsList = ({
  state,
  firstId,
  resultsId,
  ...props
}: ComponentProps<"div"> &
  Pick<ListBoxRenderProps, "state"> &
  Pick<SearchPaletteProps, "resultsId"> & { firstId?: string }) => {
  // React Aria builds its collection after the initial render.
  const firstAvailable =
    firstId !== undefined && state.collection.getItem(firstId) ? firstId : null;
  const highlight = useEffectEvent((key: string | null) => {
    state.selectionManager.setFocused(key !== null);
    state.selectionManager.setFocusedKey(key);
  });
  useEffect(() => {
    if (resultsId !== undefined) {
      highlight(firstAvailable);
    }
  }, [resultsId, firstAvailable]);
  return <div {...props} />;
};

const SearchResults = ({
  label,
  groups,
  resultsId,
  busy,
  onOpen,
}: Pick<SearchPaletteProps, "groups" | "resultsId" | "onOpen"> & {
  label: string;
  busy: boolean;
}) =>
  groups.some((group) => group.items.length > 0) && (
    <ListBox
      render={(props, { state }) => (
        <ResultsList
          {...props}
          state={state}
          firstId={
            groups.flatMap((group) => group.items).find((item) => !busy || item.availableWhileBusy)
              ?.id
          }
          resultsId={resultsId}
        />
      )}
      aria-label={label}
      selectionMode="none"
      className={`${styles.list}`}
    >
      {groups.flatMap((group) =>
        group.heading !== undefined
          ? [<SearchGroup key={group.id} group={group} onOpen={onOpen} busy={busy} />]
          : group.items.map((item) => (
              <SearchItem key={item.id} item={item} onOpen={onOpen} busy={busy} />
            )),
      )}
    </ListBox>
  );

/** A message replaces the results; otherwise the grouped results show. */
export const PaletteBody = ({
  message,
  ...results
}: Pick<SearchPaletteProps, "message" | "groups" | "resultsId" | "onOpen"> & {
  label: string;
  busy: boolean;
}) => (message ? <div className={styles.message}>{message}</div> : <SearchResults {...results} />);
