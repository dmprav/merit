import { siteTranslator } from "../../app/messages";
import type { DocsPage } from "./docs-navigation";

export const docsHead =
  (page: Exclude<DocsPage, "overview">) =>
  ({
    match: { context },
  }: {
    match: { context: { locale: Parameters<typeof siteTranslator>[0] } };
  }) => {
    const t = siteTranslator(context.locale);
    return {
      meta: [
        { title: t("common:pageTitle", { title: t(`docs.pages.${page}.title`) }) },
        { name: "description", content: t(`docs.pages.${page}.description`) },
      ],
    };
  };
