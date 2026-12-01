import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { RoundSummary } from "@merit/grantmaking/api";
import { useFormat } from "@merit/i18n/format";
import { DataTable, type TableColumn } from "@merit/tables";
import { PageHeader } from "@merit/ui/page-header";
import { PersonIdentity } from "@merit/ui/person-identity";
import { StatusIndicator } from "@merit/ui/status-indicator";
import { Tabs } from "@merit/ui/tabs";
import { Text } from "@merit/ui/text";
import { CalendarDate } from "@merit/ui/timestamp";

import styles from "./funding-rounds-view.module.css";

const ResponsibleManagerCell = ({ round }: { round: RoundSummary }) => {
  const { t } = useTranslation("fundingRounds");
  const manager = round.manager.trim();

  if (!manager) {
    return (
      <PersonIdentity
        name={t(round.managerNeedsReassignment ? "rounds.unassigned" : "preparation.unknownPerson")}
        isPlaceholder
      />
    );
  }

  return (
    <span className={styles.manager}>
      <PersonIdentity name={manager} />
      {round.managerNeedsReassignment && (
        <StatusIndicator
          label={t("rounds.reassignmentNeeded")}
          explanation={t("rounds.reassignmentExplanation")}
        />
      )}
    </span>
  );
};

type FundingRoundsProps = {
  rounds: readonly RoundSummary[];
  createAction?: ReactNode;
  renderRoundLink: (round: RoundSummary) => ReactNode;
  renderApplicationsLink: (round: RoundSummary, children: ReactNode) => ReactNode;
};

const useRoundColumns = ({
  renderRoundLink,
  renderApplicationsLink,
}: Pick<FundingRoundsProps, "renderRoundLink" | "renderApplicationsLink">) => {
  const { t } = useTranslation("fundingRounds");
  const { money } = useFormat();
  const columns: TableColumn<RoundSummary>[] = [
    {
      id: "round",
      header: t("rounds.round"),
      layout: { width: "26%", primary: true },
      cell: (round) => (
        <Text as="div" variant="emphasis">
          <div className={styles.title}>{renderRoundLink(round)}</div>
        </Text>
      ),
    },
    {
      id: "status",
      header: t("round.status"),
      layout: { width: "14%" },
      cell: (round) => (round.endedAt ? t("rounds.ended") : round.decisionStatus),
    },
    {
      id: "manager",
      header: t("preparation.responsibleManager"),
      layout: { width: "22%" },
      cell: (round) => <ResponsibleManagerCell round={round} />,
    },
    {
      id: "applications",
      header: t("applications.title"),
      layout: { width: "12%" },
      cell: (round) =>
        renderApplicationsLink(
          round,
          t("workspace.applicationCount", { count: round.applicationCount }),
        ),
    },
    {
      id: "committee",
      header: t("round.committeeDate"),
      layout: { width: "15%" },
      cell: (round) => (
        <>
          {round.meetingDate === null ? (
            t("preparation.notScheduled")
          ) : (
            <CalendarDate value={round.meetingDate} />
          )}
        </>
      ),
    },
    {
      id: "budget",
      header: t("rounds.budget"),
      layout: { width: "11%", align: "end" },
      cell: (round) => <>{round.budget === null ? t("preparation.notSet") : money(round.budget)}</>,
    },
  ];

  return columns;
};

export const FundingRoundsView = ({
  rounds,
  createAction,
  renderRoundLink,
  renderApplicationsLink,
}: FundingRoundsProps) => {
  const { t } = useTranslation(["fundingRounds", "common"]);
  const columns = useRoundColumns({ renderRoundLink, renderApplicationsLink });
  return (
    <>
      <PageHeader title={t("workspace.rounds")} actions={createAction} />
      <Tabs
        label={t("round.status")}
        scrollBackwardLabel={t("common:scrollTabsBackward")}
        scrollForwardLabel={t("common:scrollTabsForward")}
        defaultSelectedKey="inProgress"
        items={(["inProgress", "ended"] as const).map((id) => {
          const visible = rounds.filter((round) => Boolean(round.endedAt) === (id === "ended"));
          return {
            id,
            label: t(`rounds.${id}`),
            count: visible.length,
            content: (
              <DataTable
                data={visible}
                density="compact"
                columns={columns}
                getRowId={(round) => round.publicId}
                label={t("workspace.rounds")}
                emptyMessage={t(
                  id === "ended"
                    ? "rounds.emptyEnded"
                    : rounds.length
                      ? "rounds.emptyCurrent"
                      : "rounds.empty",
                )}
              />
            ),
          };
        })}
      />
    </>
  );
};
