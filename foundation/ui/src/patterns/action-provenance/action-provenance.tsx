import { useTranslation } from "react-i18next";

import type {} from "@merit/i18n";

import styles from "./action-provenance.module.css";

/** Where an action was recorded: `{ interface: "web" }` or an MCP client with its `clientId`. */
export type ActionProvenanceValue = { interface: "web" } | { interface: "mcp"; clientId: string };

/**
 * Identify the interface that recorded an action beside its actor and time. An MCP client
 * identifier describes provenance; it does not establish individual human review. Beside an
 * actor, only an MCP client is named: Merit web is the usual interface and an unrecorded one adds
 * nothing to the summary. Set detail where the interface is a record's own field, so web and
 * unrecorded interfaces remain explicit there. Pass `value` as `{ interface: "web" }`,
 * `{ interface: "mcp", clientId }`, or null when the interface was not recorded; an MCP client
 * reads "via MCP client grant-review-assistant". Prefer Attribution, which composes this with the
 * actor and Timestamp, for a full "who, through what, when" line; use ActionProvenance alone only
 * where those are already shown. Long client identifiers wrap within narrow containers; do not
 * truncate them. Copy comes from the shared common messages, so render inside Provider.
 */
export const ActionProvenance = ({
  value,
  detail = false,
}: {
  value?: ActionProvenanceValue | null;
  detail?: boolean;
}) => {
  const { t } = useTranslation("common");

  if (value?.interface !== "mcp" && !detail) {
    return null;
  }

  return (
    <span className={styles.source}>
      {!value
        ? t("provenance.unknown")
        : value.interface === "web"
          ? t("provenance.web")
          : t("provenance.mcp", { client: value.clientId })}
    </span>
  );
};
