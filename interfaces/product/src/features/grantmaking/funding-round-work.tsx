import { Link, useNavigate, type LinkOptions } from "@tanstack/react-router";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";

import type { RoundData } from "@merit/grantmaking-web/contracts/pages";
import { CreateAction } from "@merit/grantmaking-web/creation";
import { FundingRoundView } from "@merit/grantmaking-web/rounds";

import { AppPage } from "../../app/app-shell";
import { PinButton } from "../navigation/pin-button";

type FundingRoundWorkProps = Pick<
  ComponentProps<typeof FundingRoundView>,
  "section" | "onSectionChange" | "renderApplicationLink" | "renderReviewLink"
> & {
  data: RoundData;
  roundsLocation: LinkOptions;
};

export const FundingRoundScreen = (props: FundingRoundWorkProps) => {
  const { t } = useTranslation("web");

  return (
    <AppPage
      width="full"
      contained
      breadcrumbAction={
        <PinButton
          target={{ kind: "round", id: props.data.round.id }}
          title={props.data.round.title}
        />
      }
      breadcrumb={[
        <Link key="rounds" {...props.roundsLocation} activeOptions={{ exact: true }}>
          {t("navigation.rounds")}
        </Link>,
        props.data.round.title,
      ]}
    >
      <FundingRoundContent
        key={`${props.data.round.id}/${Boolean(props.data.preparation)}`}
        {...props}
      />
    </AppPage>
  );
};

const FundingRoundContent = ({ data, roundsLocation, ...props }: FundingRoundWorkProps) => {
  const navigate = useNavigate();

  return (
    <FundingRoundView
      {...props}
      round={data.round}
      closure={data.closure}
      endedClosure={data.endedClosure}
      preparation={
        data.preparation
          ? { data: data.preparation, onDeleted: () => navigate(roundsLocation) }
          : undefined
      }
      applicationList={data.applicationList}
      applicationAction={
        !data.round.endedAt &&
        data.createApplication && <CreateAction data={data.createApplication} />
      }
    />
  );
};
