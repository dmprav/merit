import { Trans, useTranslation } from "react-i18next";

import { RoutedLink } from "../../app/routed-link";
import { DocsArticle } from "./docs-layout";
import styles from "./docs.module.css";

export const RoundGuide = () => {
  const { t } = useTranslation("site");

  return (
    <DocsArticle
      page="rounds"
      next="applications"
      sections={[
        {
          id: "create",
          title: t("docs.pages.rounds.create.title"),
          children: (
            <>
              <ol className={styles.steps}>
                {(["first", "second", "third"] as const).map((key) => (
                  <li key={key}>{t(`docs.pages.rounds.create.steps.${key}`)}</li>
                ))}
              </ol>
              <p className={styles.note}>{t("docs.pages.rounds.create.access")}</p>
            </>
          ),
        },
        {
          id: "criteria-budget",
          title: t("docs.pages.rounds.criteriaBudget.title"),
          children: (
            <>
              <p>{t("docs.pages.rounds.criteriaBudget.body")}</p>
              <RoutedLink variant="standalone" to="/docs/decisions" hash="budget">
                {t("docs.pages.decisions.budget.title")}
              </RoutedLink>
            </>
          ),
        },
        {
          id: "applications",
          title: t("docs.pages.rounds.intake.title"),
          children: (
            <>
              <p>{t("docs.pages.rounds.intake.body")}</p>
              <RoutedLink variant="standalone" to="/docs/applications">
                {t("docs.pages.rounds.intake.action")}
              </RoutedLink>
            </>
          ),
        },
        {
          id: "revisions",
          title: t("docs.pages.rounds.revisions.title"),
          children: (
            <>
              <p>{t("docs.pages.rounds.revisions.body")}</p>
              <RoutedLink variant="standalone" to="/docs/applications" hash="revisions">
                {t("docs.pages.rounds.revisions.action")}
              </RoutedLink>
            </>
          ),
        },
        {
          id: "delete",
          title: t("docs.pages.rounds.delete.title"),
          children: <p>{t("docs.pages.rounds.delete.body")}</p>,
        },
        {
          id: "saving",
          title: t("docs.pages.rounds.saving.title"),
          children: (
            <>
              <h3>{t("docs.pages.rounds.saving.detailsTitle")}</h3>
              <p>
                <Trans
                  t={t}
                  i18nKey="docs.pages.rounds.saving.details"
                  components={{ control: <strong /> }}
                />
              </p>
              <h3>{t("docs.pages.rounds.saving.writingTitle")}</h3>
              <p>
                <Trans
                  t={t}
                  i18nKey="docs.pages.rounds.saving.writing"
                  components={{ control: <strong /> }}
                />
              </p>
              <p className={styles.note}>{t("docs.pages.rounds.saving.access")}</p>
            </>
          ),
        },
      ]}
    />
  );
};
