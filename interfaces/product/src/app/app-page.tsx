import { useLocation } from "@tanstack/react-router";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";

import { ApplicationPage } from "@merit/ui/application-shell";

export const AppPage = (
  props: Omit<ComponentProps<typeof ApplicationPage>, "locationKey" | "breadcrumbLabel">,
) => {
  const { t } = useTranslation("web");
  const pathname = useLocation({ select: (location) => location.pathname });

  return (
    <ApplicationPage
      {...props}
      locationKey={pathname}
      breadcrumbLabel={t("navigation.breadcrumb")}
    />
  );
};
