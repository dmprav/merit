import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";

import type { RoundsData } from "@merit/grantmaking-web/contracts/pages";
import { CreateAction } from "@merit/grantmaking-web/creation";
import { FundingRoundsView } from "@merit/grantmaking-web/rounds/list";

import { AppPage } from "../../app/app-shell";

export const FundingRoundsWork = ({
  data,
  ...props
}: Pick<ComponentProps<typeof FundingRoundsView>, "renderRoundLink" | "renderApplicationsLink"> & {
  data: RoundsData;
}) => {
  const { t } = useTranslation("web");

  return (
    <AppPage width="full" breadcrumb={[t("navigation.rounds")]}>
      <FundingRoundsView
        {...props}
        rounds={data.rounds}
        createAction={data.createRound && <CreateAction data={data.createRound} />}
      />
    </AppPage>
  );
};
