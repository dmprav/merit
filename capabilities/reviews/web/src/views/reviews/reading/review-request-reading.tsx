import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { compareReviewBasis, reviewFreshness, type ReviewState } from "@merit/reviews/domain";
import { Inline, Stack } from "@merit/ui/layout";
import { PersonIdentity } from "@merit/ui/person-identity";
import { SectionHeader } from "@merit/ui/section-header";
import { Text } from "@merit/ui/text";

import type { ReviewApplication, ReviewRound } from "../../../contracts/reviews";
import styles from "../review-work.module.css";
import { RequestDetails } from "./request-details";

export const PendingRequests = ({
  pending,
  focusedId,
  application,
  round,
  requestActions,
}: {
  application: ReviewApplication;
  round: ReviewRound;
  requestActions?: (request: ReviewState["requests"][number]) => ReactNode;
  focusedId?: string;
  pending: ReviewState["requests"];
}) => {
  const { t } = useTranslation("reviews");
  return (
    <Stack as="section" gap={3} aria-label={t("awaitingTitle")}>
      {!focusedId && (
        <div className={styles.reviewHeader}>
          <SectionHeader title={t("awaitingTitle")} count={pending.length} />
        </div>
      )}
      {pending.map((request) => {
        const basis = compareReviewBasis(request, {
          applicationVersion: application.version,
          criteriaVersion: round.criteriaVersion,
          criteria: round.criteria,
        });
        const freshness = reviewFreshness(basis);
        return (
          <article key={request.id} aria-label={request.reviewer} className={styles.pendingRow}>
            <div className={styles.requestPerson}>
              <PersonIdentity name={request.reviewer} description={t("outstanding")} />
              {focusedId && <RequestDetails request={request} />}
              {freshness === "outdated" ? (
                <div className={styles.requestChange}>
                  <Text as="p" variant="caption">
                    {t("requestChanged")}
                  </Text>
                </div>
              ) : (
                freshness === "unknown" && (
                  <div className={styles.requestChange}>
                    <Text as="p" variant="caption">
                      {t("basisUnknown")}
                    </Text>
                  </div>
                )
              )}
            </div>
            {requestActions?.(request)}
          </article>
        );
      })}
    </Stack>
  );
};

export const ReviewRequestHistory = ({ requests }: { requests: ReviewState["requests"] }) => {
  const { t } = useTranslation("reviews");
  return (
    <section aria-label={t("requestHistory")} className={styles.requestHistory}>
      <Stack as="ul" gap={0} divided="between">
        {requests.map((request) => (
          <li key={request.id} className={styles.requestEntry}>
            <Inline justify="between">
              <PersonIdentity name={request.reviewer} />
              <span>
                {t(
                  request.status === "outstanding"
                    ? "outstanding"
                    : request.status === "received"
                      ? "received"
                      : request.closedBy?.cause === "application_withdrawn"
                        ? "closedWithdrawn"
                        : request.closedBy?.cause === "round_ended"
                          ? "closedRoundEnded"
                          : "cancelled",
                )}
              </span>
            </Inline>
            <RequestDetails request={request} />
          </li>
        ))}
      </Stack>
    </section>
  );
};
