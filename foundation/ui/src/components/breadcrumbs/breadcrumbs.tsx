import { Children, type ReactNode } from "react";

import styles from "./breadcrumbs.module.css";

/**
 * Show meaningful parent destinations in hierarchy order, followed by the current page as plain
 * text. Supply `label`, a translated navigation name such as "Breadcrumb", and `items`: native or
 * router links for parents, followed by a non-link current-page label. Breadcrumbs owns the
 * navigation landmark, ordered list, decorative separators and aria-current="page"; features own
 * destinations and preserved route context. Long labels wrap and stay readable. Keep tabs and
 * editing states outside the trail. An empty trail renders nothing. ApplicationPage positions the
 * component in its top bar.
 */
export const Breadcrumbs = ({ label, items }: { label: string; items: readonly ReactNode[] }) => {
  const crumbs = Children.toArray(items);
  if (!crumbs.length) {
    return null;
  }

  return (
    <nav aria-label={label} className={styles.breadcrumbs}>
      <ol className={styles.list} role="list">
        {crumbs.map((item, index) => (
          <li key={index} className={styles.item}>
            {index > 0 && (
              <span aria-hidden="true" className={styles.separator}>
                /
              </span>
            )}
            {index === crumbs.length - 1 ? <span aria-current="page">{item}</span> : item}
          </li>
        ))}
      </ol>
    </nav>
  );
};
