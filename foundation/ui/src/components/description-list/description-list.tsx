import type { ReactNode } from "react";

import { Text } from "../text/text";
import styles from "./description-list.module.css";

/**
 * DescriptionList and DescriptionListItem present label/value pairs with native dl, dt, and dd
 * semantics. They own typography, item spacing, and wrapping. Each value sits close to its own
 * label and has no minimum height; a control that needs one brings it. Choose the layout by how
 * people read the facts:
 *
 * - stacked: descriptive facts, labels above values.
 * - rows: compact property panels, labels beside values in a fixed column; rows stack again in
 *   containers narrower than 17rem.
 * - columns: a short summary of separate facts, side by side where there is room.
 * - figures: amounts to compare, with values aligned at the end in tabular figures.
 *
 * divided rules off each item, for a record people edit row by row. Features supply labels, values,
 * formatting, and conditional items, and keep the list's width and surrounding panels. The list's
 * labels are muted. Compose it with DescriptionListItem children. Use Badge for statuses and
 * PersonIdentity for people inside values.
 */
export const DescriptionList = ({
  children,
  layout = "stacked",
  divided = false,
}: {
  children: ReactNode;
  layout?: "stacked" | "rows" | "columns" | "figures";
  divided?: boolean;
}) => (
  <dl className={styles.list} data-layout={layout} data-divided={divided || undefined}>
    {children}
  </dl>
);

/**
 * One label/value pair: `label` and its value as `children`. `labelId` names the label so a control
 * in the value can refer to it. Use Badge for statuses and PersonIdentity for people inside values.
 */
export const DescriptionListItem = ({
  label,
  labelId,
  children,
}: {
  label: ReactNode;
  /** Names the label so a control in the value can refer to it. */
  labelId?: string;
  children: ReactNode;
}) => (
  <div className={styles.item}>
    <dt id={labelId} className={styles.label}>
      {label}
    </dt>
    <dd className={styles.value}>{children}</dd>
  </div>
);

/** Present a single formatted amount, drawing attention to it when the caller requests it. */
export const DescriptionListFigure = ({
  label,
  amount,
  tone = "emphasis",
}: {
  label: string;
  amount: string;
  tone?: "emphasis" | "attention";
}) => (
  <DescriptionList layout="figures">
    <DescriptionListItem label={label}>
      <Text as="strong" variant={tone}>
        {amount}
      </Text>
    </DescriptionListItem>
  </DescriptionList>
);
