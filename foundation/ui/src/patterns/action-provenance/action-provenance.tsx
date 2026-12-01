import { useTranslation } from "react-i18next";

import type {} from "@merit/i18n";

import styles from "./action-provenance.module.css";

/** The interface that recorded the action under its actor's authority. */
export type ActionProvenanceValue =
  | { interface: "web" }
  | { interface: "assistant" }
  | { interface: "mcp"; clientId: string };

/** Name the assistant or verified MCP client beside an actor. A detail field also names web
 * and historical entries with an unrecorded interface. */
export const ActionProvenance = ({
  value,
  detail = false,
}: {
  value?: ActionProvenanceValue | null;
  detail?: boolean;
}) => {
  const { t } = useTranslation("common");

  if ((!value || value.interface === "web") && !detail) {
    return null;
  }

  return (
    <span className={styles.source}>
      {!value
        ? t("provenance.unknown")
        : value.interface === "mcp"
          ? t("provenance.mcp", { client: value.clientId })
          : t(`provenance.${value.interface}`)}
    </span>
  );
};
