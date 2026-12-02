import { useTranslation } from "react-i18next";

import { DocsArticle } from "./docs-layout";
import styles from "./docs.module.css";

export const DecisionGuide = () => {
  const { t } = useTranslation("site");

  return (
    <DocsArticle
      page="decisions"
      next="mcp"
      sections={[
        {
          id: "record",
          title: t("docs.pages.decisions.record.title"),
          children: (
            <ol className={styles.steps}>
              {(["open", "outcome", "details", "save"] as const).map((step) => (
                <li key={step}>{t(`docs.pages.decisions.record.${step}`)}</li>
              ))}
            </ol>
          ),
        },
        {
          id: "budget",
          title: t("docs.pages.decisions.budget.title"),
          children: (
            <>
              <p>{t("docs.pages.decisions.budget.balances")}</p>
              <p className={styles.example}>{t("docs.pages.decisions.budget.example")}</p>
            </>
          ),
        },
        {
          id: "amend",
          title: t("docs.pages.decisions.amend.title"),
          children: (
            <>
              <p>{t("docs.pages.decisions.amend.version")}</p>
              <p>{t("docs.pages.decisions.amend.conflict")}</p>
            </>
          ),
        },
        {
          id: "end-round",
          title: t("docs.pages.decisions.end.title"),
          children: (
            <>
              <ol className={styles.steps}>
                {(["open", "resolve", "confirm"] as const).map((step) => (
                  <li key={step}>{t(`docs.pages.decisions.end.${step}`)}</li>
                ))}
              </ol>
              <p className={styles.note} data-tone="warning">
                {t("docs.pages.decisions.end.effect")}
              </p>
            </>
          ),
        },
      ]}
    />
  );
};
