import type { ReactNode } from "react";

import { Avatar } from "../../components/avatar/avatar";
import { useFrameOutline } from "../../components/dialog/frame";
import type { IconName } from "../../components/icon/icon-base";
import styles from "./person-identity.module.css";

/**
 * A person's visible name with decorative initials, for property values, lists, attribution and
 * account controls. Supply `name`; the name carries the accessible identity and the Avatar is
 * decorative. Keep prose mentions and audit sentences as text, and keep workspace marks separate
 * from people. Compact names use the compact avatar and the surrounding typography; a `description`
 * or a heading `nameAs` switches to the regular avatar. `description` is supporting phrasing
 * content (text, spans, links, badges), such as an email, role or "4 November 2026 · Application
 * v1"; it aligns under the name and the avatar centers beside both lines. `annotation` is a short
 * identity qualifier beside the name, such as "You". `status` is a compact account qualifier, such
 * as a plain Badge "Account disabled", when there is no dedicated account column. `isPlaceholder`
 * with a visible label such as "Unassigned" shows a dashed, unfilled avatar and muted name in the
 * same slot, without presenting absence as a warning. `nameAs` makes the name a heading when it
 * introduces a section; `"outline"` takes the level the surrounding frame or section gives its
 * next heading, so names sit one level below the section that holds them. Names stay at regular
 * body weight. Wrap it in a real Link for navigation.
 * Put workflow status, dates and actions in their own cells or adjacent content, and keep account
 * menus and domain status logic with the feature. Long names wrap and rows grow; never override
 * avatar dimensions locally.
 */
export const PersonIdentity = ({
  name,
  icon,
  description,
  annotation,
  status,
  isPlaceholder = false,
  nameAs = "span",
}: {
  name: string;
  /** A glyph in place of initials, for an author that is not a person, such as Merit AI. */
  icon?: IconName;
  description?: ReactNode;
  /** Short identity qualifier, such as “You”; workflow status belongs outside the identity. */
  annotation?: string;
  /** A visible account status badge beside the name; the caller owns its meaning and tone. */
  status?: ReactNode;
  /** No person is selected: a dashed avatar and muted name keep the alignment of a person. */
  isPlaceholder?: boolean;
  nameAs?: "span" | "h2" | "h3" | "outline";
}) => {
  const { level } = useFrameOutline();
  const Name = nameAs === "outline" ? (`h${level}` as const) : nameAs;
  const Container = Name === "span" ? "span" : "div";

  return (
    <Container
      className={styles.identity}
      data-detailed={description != null}
      data-placeholder={isPlaceholder || undefined}
    >
      <Avatar
        name={isPlaceholder ? undefined : name}
        icon={icon}
        size={description != null || Name !== "span" ? "regular" : "compact"}
      />
      <Container className={styles.copy}>
        <Container className={styles.nameLine}>
          <Name className={styles.name}>{name}</Name>
          {annotation && <span className={styles.annotation}>{annotation}</span>}
          {status}
        </Container>
        {description != null && <span className={styles.description}>{description}</span>}
      </Container>
    </Container>
  );
};
