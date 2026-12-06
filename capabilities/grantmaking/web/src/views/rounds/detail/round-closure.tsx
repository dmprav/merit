import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { RoundClosureSummary } from "@merit/grantmaking/api";
import { useFormat } from "@merit/i18n/format";
import { decodeMoney, type Money } from "@merit/money";
import { Attribution } from "@merit/ui/attribution";
import { Button } from "@merit/ui/button";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { DialogContent, ModalDialog } from "@merit/ui/dialog";
import { Inline, Stack } from "@merit/ui/layout";
import { Notice } from "@merit/ui/notice";
import { Section } from "@merit/ui/sections";
import { Text } from "@merit/ui/text";
import { useEventToast, useToastWhile } from "@merit/ui/toast";

import type { RoundClosureData } from "../../../contracts/pages";
import {
  useEndedRoundClosure,
  useRoundClosure,
} from "../../../controllers/rounds/use-round-closure";

type Props = {
  data: RoundClosureData;
  title: string;
  renderApplicationLink?: (application: { id: string; title: string }) => ReactNode;
};

export const RoundClosure = ({ data, title, renderApplicationLink }: Props) => {
  const { t } = useTranslation("fundingRounds");
  const {
    open,
    changeOpen,
    summary,
    pending,
    saving,
    error,
    refreshError,
    endedCount,
    load,
    save,
    retryRefresh,
  } = useRoundClosure(data);
  useEventToast(endedCount, { tone: "success", message: t("closure.ended") });
  useToastWhile(
    refreshError && {
      tone: "warning",
      message: t("closure.refreshError"),
      action: { label: t("closure.refresh"), onPress: () => void retryRefresh() },
    },
  );
  return (
    <ModalDialog
      title={t("closure.action")}
      context={title}
      contextLabel={t("rounds.round")}
      trigger={<Button variant="secondary">{t("closure.action")}</Button>}
      isOpen={open}
      isDismissDisabled={saving}
      onOpenChange={changeOpen}
    >
      <DialogContent
        feedback={error && <Notice tone="warning">{t(`closure.${error}`)}</Notice>}
        footer={
          <Inline>
            <Button variant="secondary" isDisabled={saving} onPress={() => changeOpen(false)}>
              {t("closure.cancel")}
            </Button>
            {!pending && !summary && (
              <Button onPress={() => void load()}>{t("closure.retry")}</Button>
            )}
            {summary && !summary.endedAt && summary.unresolved.length === 0 && (
              <Button variant="primary" isDisabled={pending} onPress={() => void save()}>
                {t("closure.confirm")}
              </Button>
            )}
          </Inline>
        }
      >
        {summary ? (
          <ClosureSummary
            summary={summary}
            renderApplicationLink={renderApplicationLink}
            pending={pending}
            confirmConditions={save}
          />
        ) : (
          pending && <p role="status">{t("closure.loading")}</p>
        )}
      </DialogContent>
    </ModalDialog>
  );
};

/**
 * How an ended round closed, read-only on its overview: when and by whom it ended, what it funded
 * and declined, what it committed against the budget, and the awards whose conditions were met.
 */
export const RoundClosed = ({
  data,
  budget,
  renderApplicationLink,
}: Pick<Props, "data" | "renderApplicationLink"> & { budget: Money | null }) => {
  const { t } = useTranslation("fundingRounds");
  const { summary, failed, retry } = useEndedRoundClosure(data);
  return (
    <Section title={t("closure.howItClosed")}>
      {summary ? (
        <ClosureSummary
          summary={summary}
          budget={budget}
          renderApplicationLink={renderApplicationLink}
        />
      ) : failed ? (
        <Stack gap={2}>
          <Notice tone="warning">{t("closure.loadFailed")}</Notice>
          <div>
            <Button variant="secondary" onPress={retry}>
              {t("closure.retry")}
            </Button>
          </div>
        </Stack>
      ) : (
        <p role="status">{t("closure.loading")}</p>
      )}
    </Section>
  );
};

const ClosureSummary = ({
  summary,
  budget = null,
  renderApplicationLink,
  pending = false,
  confirmConditions,
}: Pick<Props, "renderApplicationLink"> & {
  summary: RoundClosureSummary;
  /** Shown beside the committed total once the round has ended. */
  budget?: Money | null;
  pending?: boolean;
  /** Offered for each outstanding condition while the round is open. */
  confirmConditions?: (item: RoundClosureSummary["unresolved"][number]) => Promise<void>;
}) => {
  const { t } = useTranslation("fundingRounds");
  const { money } = useFormat();
  const committed = money(decodeMoney(summary.committed));
  return (
    <Stack gap={4}>
      <DescriptionList layout="figures">
        <DescriptionListItem label={t("closure.funded")}>{summary.funded}</DescriptionListItem>
        <DescriptionListItem label={t("budget.committed")}>
          {summary.endedAt && budget
            ? t("closure.committedOfBudget", { committed, budget: money(budget) })
            : committed}
        </DescriptionListItem>
        <DescriptionListItem label={t("closure.declined")}>{summary.declined}</DescriptionListItem>
      </DescriptionList>
      {summary.unresolved.length > 0 && (
        <Stack as="section" gap={2}>
          <h3>
            <Text variant="emphasis">{t("closure.unresolved")}</Text>
          </h3>
          <ul>
            {summary.unresolved.map((item) => (
              <li key={item.publicId}>
                <Stack gap={1}>
                  {renderApplicationLink?.({ id: item.publicId, title: item.title }) ?? item.title}
                  <Text variant="supporting">{t(`closure.${item.reason}`)}</Text>
                  {item.reason === "conditions" && confirmConditions && (
                    <>
                      <p>{item.conditions}</p>
                      <div>
                        <Button
                          variant="secondary"
                          isDisabled={pending}
                          onPress={() => void confirmConditions(item)}
                        >
                          {t("closure.markMet")}
                        </Button>
                      </div>
                    </>
                  )}
                </Stack>
              </li>
            ))}
          </ul>
        </Stack>
      )}
      {summary.outstandingReviews > 0 && (
        <Notice tone="warning">
          {t("closure.closingReviews", { count: summary.outstandingReviews })}
        </Notice>
      )}
      {summary.endedAt && summary.conditionsConfirmed.length > 0 && (
        <Stack as="section" gap={2}>
          <h3>
            <Text variant="emphasis">{t("closure.fundedWithConditions")}</Text>
          </h3>
          <ul>
            {summary.conditionsConfirmed.map((item) => (
              <li key={item.publicId}>
                <Stack gap={1}>
                  {renderApplicationLink?.({ id: item.publicId, title: item.title }) ?? item.title}
                  <Text variant="supporting">{t("closure.conditionsConfirmed")}</Text>
                </Stack>
              </li>
            ))}
          </ul>
        </Stack>
      )}
      {summary.endedAt ? (
        <Stack gap={1}>
          <p>{t("closure.ended")}</p>
          <Attribution actor={summary.endedBy} recordedAt={summary.endedAt} />
        </Stack>
      ) : (
        <p>{t("closure.permanent")}</p>
      )}
    </Stack>
  );
};
