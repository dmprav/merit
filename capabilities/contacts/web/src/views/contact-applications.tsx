import { useTranslation } from "react-i18next";

import type { PageSource } from "@merit/query/contracts";
import { RemotePagedContent } from "@merit/query/pages";
import { Stack } from "@merit/ui/layout";
import { PagedContent } from "@merit/ui/paged-content";
import { Text } from "@merit/ui/text";

import type { ContactApplication } from "../contracts";
import type { RenderApplicationLink } from "./links";

/** Every application a contact relates to, one page at a time. */
export const ContactApplications = ({
  source,
  renderApplicationLink,
}: {
  source: PageSource<ContactApplication> | undefined;
  renderApplicationLink: RenderApplicationLink;
}) => {
  const { t } = useTranslation("contacts");

  return (
    <RemotePagedContent source={source} entries={[]} active>
      {(page) => (
        <PagedContent
          {...page}
          labels={{
            loading: t("applicationsLoading"),
            failed: t("applicationsFailed"),
            unavailable: t("applicationsUnavailable"),
            more: t("applicationsMore"),
          }}
        >
          {(entries) =>
            entries.length === 0 ? (
              <Text as="p" variant="missing">
                {t("noApplications")}
              </Text>
            ) : (
              <Stack as="ul" gap={0} divided="between">
                {entries.map((application) => (
                  <li key={application.publicId}>
                    {renderApplicationLink(
                      application,
                      <>
                        <span>{application.title}</span>{" "}
                        <Text variant="supporting">
                          {t("applicationContext", {
                            relationships: application.relationships
                              .map((relationship) => t(`applicationRelationships.${relationship}`))
                              .join(", "),
                            round: application.roundTitle,
                          })}
                        </Text>
                      </>,
                      { variant: "row" },
                    )}
                  </li>
                ))}
              </Stack>
            )
          }
        </PagedContent>
      )}
    </RemotePagedContent>
  );
};
