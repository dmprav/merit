import { useTranslation } from "react-i18next";

import type { ReviewState } from "@merit/reviews/domain";
import { ActionProvenance } from "@merit/ui/action-provenance";
import { Text } from "@merit/ui/text";
import { Timestamp } from "@merit/ui/timestamp";

import styles from "../review-work.module.css";

type Request = ReviewState["requests"][number];

const RequestEvent = ({
  label,
  actor,
}: {
  label: string;
  actor: NonNullable<Request["recorder"]>;
}) => {
  return (
    <p className={styles.requestEvent}>
      <span>{label}</span>
      <Timestamp value={actor.recordedAt} />
      <ActionProvenance value={actor.provenance} />
    </p>
  );
};

/** Request basis and audit events are kept together in both list and selected views. */
export const RequestDetails = ({ request }: { request: Request }) => {
  const { t } = useTranslation("reviews");

  return (
    <Text as="div" variant="caption">
      <div className={styles.requestDetails}>
        <p>
          {request.applicationVersion === null
            ? t("applicationBasisUnknown")
            : t("requestSubmission", { version: request.applicationVersion })}
          {", "}
          {request.criteriaVersion === null
            ? t("criteriaBasisUnknown")
            : t("requestCriteria", { version: request.criteriaVersion })}
        </p>
        {request.recorder ? (
          <RequestEvent
            label={t("requestAdded", { name: request.recorder.name })}
            actor={request.recorder}
          />
        ) : (
          <p>{t("recorderUnknown")}</p>
        )}
        {request.closedBy && (
          <RequestEvent
            label={
              request.closedBy.cause === "application_withdrawn"
                ? t("requestClosedWithdrawn", { name: request.closedBy.name })
                : request.closedBy.cause === "round_ended"
                  ? t("requestClosedRoundEnded", { name: request.closedBy.name })
                  : t("requestClosed", {
                      status: t(request.status === "received" ? "received" : "cancelled"),
                      name: request.closedBy.name,
                    })
            }
            actor={request.closedBy}
          />
        )}
      </div>
    </Text>
  );
};
