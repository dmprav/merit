import { useTranslation } from "react-i18next";

import type { ActivityEntry } from "@merit/grantmaking/api";
import { ActionProvenance } from "@merit/ui/action-provenance";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { Reading, Stack } from "@merit/ui/layout";
import { Text } from "@merit/ui/text";

export type DetailFacts = {
  reason: string | null;
  /** The interface was not recorded; the line names any recorded assistant or MCP client itself. */
  unrecordedSource: boolean;
  /** The remembered name of a record that is no longer available. */
  removedName: string | null;
};

/**
 * The facts the entry line does not already show, or null when there are none and the entry
 * offers no Details.
 */
export const detailFacts = (entry: ActivityEntry): DetailFacts | null => {
  const facts: DetailFacts = {
    reason: entry.reason || null,
    unrecordedSource: !entry.provenance,
    removedName: entry.record ? null : entry.subject.name || null,
  };
  return facts.reason || facts.unrecordedSource || facts.removedName ? facts : null;
};

export const ActivityDetails = ({ facts }: { facts: DetailFacts }) => {
  const { t } = useTranslation("fundingRounds");
  const { reason, unrecordedSource, removedName } = facts;
  return (
    <Stack gap={5}>
      {(removedName || unrecordedSource) && (
        <DescriptionList layout="rows">
          {removedName && (
            <DescriptionListItem label={t("activity.record")}>
              {removedName}
              <Text variant="missing">{t("activity.unavailableRecord")}</Text>
            </DescriptionListItem>
          )}
          {unrecordedSource && (
            <DescriptionListItem label={t("activity.source")}>
              <ActionProvenance value={null} detail />
            </DescriptionListItem>
          )}
        </DescriptionList>
      )}
      {reason && (
        <DescriptionList>
          <DescriptionListItem label={t("activity.reason")}>
            <Reading prose={false} as="p">
              {reason}
            </Reading>
          </DescriptionListItem>
        </DescriptionList>
      )}
    </Stack>
  );
};
