import { useContext, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { administratorInvitationState, type OrganizationSummary } from "@merit/organizations/api";
import { Badge } from "@merit/ui/badge";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { Notice } from "@merit/ui/notice";
import { Text } from "@merit/ui/text";
import { Timestamp } from "@merit/ui/timestamp";

import { AdminReadTime } from "../../../app/messages";
import type { Organization } from "../contracts";
import styles from "./organization.module.css";

type Invitation = Organization["invitation"];

const watchFocus = (refresh: () => void) => {
  window.addEventListener("focus", refresh);
  return () => window.removeEventListener("focus", refresh);
};

// Use the request clock on the server and during hydration. Subsequent reads, renders
// and returning to this tab check expiry against the current clock.
export const useInvitationState = (
  invitation: OrganizationSummary["invitation"] | Invitation,
  hasOwner = false,
) => {
  const readAt = useContext(AdminReadTime);
  return useSyncExternalStore(
    watchFocus,
    () => administratorInvitationState(invitation, new Date(), hasOwner),
    () => administratorInvitationState(invitation, new Date(readAt ?? Date.now()), hasOwner),
  );
};

export const useInvitationNeedsAttention = (invitation: Invitation) => {
  const state = useInvitationState(invitation);
  return (
    state === "needsAdmin" ||
    state === "expired" ||
    (state === "pending" && invitation?.delivery !== "sent")
  );
};

const invitationPresentation = {
  needsAdmin: { label: "needsAdmin", tone: "warning" },
  expired: { label: "expired", tone: "warning" },
  pending: { label: "pending", tone: "neutral" },
  joined: { label: "joined", tone: "success" },
  failed: { label: "deliveryFailedShort", tone: "danger" },
  unconfirmed: { label: "deliveryPendingShort", tone: "warning" },
} as const;

export const InvitationBadge = ({
  invitation,
  hasOwner = false,
  appearance,
}: {
  invitation: OrganizationSummary["invitation"] | Invitation;
  hasOwner?: boolean;
  appearance?: "plain";
}) => {
  const { t } = useTranslation("administration");
  const state = useInvitationState(invitation, hasOwner);
  const delivery = appearance === "plain" && state === "pending" ? invitation?.delivery : undefined;
  const presentation =
    invitationPresentation[
      delivery === "failed" ? "failed" : delivery === "pending" ? "unconfirmed" : state
    ];
  return (
    <Badge appearance={appearance} tone={presentation.tone} icon="clock">
      {t(presentation.label)}
    </Badge>
  );
};

const InvitationRecord = ({ invitation }: { invitation: NonNullable<Invitation> }) => {
  const { t } = useTranslation("administration");

  return (
    <DescriptionList>
      <DescriptionListItem label={t(invitation.revokedAt ? "previousRecipient" : "recipient")}>
        {invitation.email}
      </DescriptionListItem>
      {invitation.acceptedAt ? (
        <DescriptionListItem label={t("acceptedLabel")}>
          <Timestamp value={new Date(invitation.acceptedAt).toISOString()} />
        </DescriptionListItem>
      ) : (
        !invitation.revokedAt && (
          <>
            <DescriptionListItem label={t("emailStatus")}>
              {t(
                invitation.delivery === "pending"
                  ? "deliveryPendingShort"
                  : invitation.delivery === "failed"
                    ? "deliveryFailedShort"
                    : "sent",
              )}
            </DescriptionListItem>
            <DescriptionListItem label={t("expiresLabel")}>
              <Timestamp value={new Date(invitation.expiresAt).toISOString()} />
            </DescriptionListItem>
          </>
        )
      )}
    </DescriptionList>
  );
};

export const InvitationSummary = ({
  invitation,
  hasOwner = false,
  showStatus = true,
}: {
  invitation: Invitation;
  hasOwner?: boolean;
  showStatus?: boolean;
}) => {
  const { t } = useTranslation("administration");
  const state = useInvitationState(invitation, hasOwner);

  return (
    <div className={styles.stack}>
      {showStatus && (
        <div>
          <InvitationBadge invitation={invitation} hasOwner={hasOwner} />
        </div>
      )}
      {invitation && <InvitationRecord invitation={invitation} />}
      {state === "joined" ? (
        <Text as="p" variant="caption">
          {t("joinedHelp")}
        </Text>
      ) : state === "needsAdmin" ? (
        <Notice tone="warning">{t("needsAdminHelp")}</Notice>
      ) : (
        <>
          {state === "expired" && <Notice tone="warning">{t("expiredHelp")}</Notice>}
          {invitation?.delivery === "failed" && <Notice tone="danger">{t("failed")}</Notice>}
          {invitation?.delivery === "pending" && (
            <Notice tone="neutral">{t("deliveryPending")}</Notice>
          )}
        </>
      )}
    </div>
  );
};
