import { useTranslation } from "react-i18next";

import type {} from "@merit/i18n";

import {
  type ActionProvenanceValue,
  ActionProvenance,
} from "../action-provenance/action-provenance";
import { Timestamp } from "../timestamp/timestamp";
import styles from "./attribution.module.css";

/**
 * Who recorded something, through which interface, and when, as a muted caption line under recorded
 * events, summaries and history entries. Supply `actor` as the person's name, or null when the name
 * was not recorded. Supply `provenance` only where the record keeps the interface; beside the
 * actor, Merit AI and MCP clients are named. Supply `recordedAt` as an ISO instant, shown through
 * Timestamp in the viewer's local time. Omit provenance or recordedAt where the record does not
 * keep them; do not invent placeholders. Each TimelineEntry takes an Attribution; use it there
 * rather than composing names and dates by hand. Use ActionProvenance with `detail` instead when
 * the interface is the record's own field. Parts wrap on narrow widths. With `actor` null the line
 * reads "Recorded by Name not recorded".
 */
export const Attribution = ({
  actor,
  action = "recorded",
  provenance,
  recordedAt,
}: {
  actor: string | null;
  /** What the actor did: recorded the record, or ran the work that produced it. */
  action?: "recorded" | "ran";
  /** Names an MCP client beside the actor when one was recorded. */
  provenance?: ActionProvenanceValue | null;
  /** An instant, shown in the viewer's local time. */
  recordedAt?: string;
}) => {
  const { t } = useTranslation("common");
  return (
    <div className={styles.attribution}>
      <span>
        {t(action === "ran" ? "ranBy" : "recordedBy", { name: actor ?? t("unknownActor") })}
      </span>
      {provenance !== undefined && <ActionProvenance value={provenance} />}
      {recordedAt && <Timestamp value={recordedAt} />}
    </div>
  );
};
