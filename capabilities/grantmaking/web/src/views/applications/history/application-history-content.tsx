import type { ComponentProps, Ref } from "react";
import { useTranslation } from "react-i18next";

import type { IntakeState } from "@merit/applications-web/contracts";
import { PagedContent, type PagedContentState } from "@merit/ui/paged-content";
import { Section, Sections } from "@merit/ui/sections";

import {
  ApplicationAuditHistory,
  RecordedChange,
  useRecordedChange,
} from "./application-audit-history";
import { ApplicationHistory } from "./application-history";

type ApplicationHistoryContentProps = Omit<
  ComponentProps<typeof ApplicationHistory>,
  "history" | "hasMore"
> & {
  /** The application's recorded history, as loaded so far. */
  page: PagedContentState<IntakeState["history"][number]>;
  /** Focuses the version history's title when the reference pane opens it. */
  headingRef?: Ref<HTMLHeadingElement>;
};

/**
 * An application's history reference: its version history, then the recorded intake activity once
 * there is any, as one set of sections. The version history keeps its title while its entries load,
 * fail or are no longer available. Opening a recorded change shows it in place of both; Back
 * returns to them as they were. Key by application and visit to start afresh.
 */
export const ApplicationHistoryContent = ({
  page,
  headingRef,
  ...props
}: ApplicationHistoryContentProps) => {
  const { t } = useTranslation("fundingRounds");
  const {
    selected,
    rootRef,
    headingRef: changeHeadingRef,
    open,
    back,
  } = useRecordedChange(page.entries);

  return (
    <>
      <div
        ref={
          selected
            ? undefined
            : (node) => {
                rootRef.current = node;
              }
        }
        hidden={Boolean(selected)}
      >
        <Sections>
          <Section title={t("history.title")} headingRef={headingRef}>
            <PagedContent {...page}>
              {(entries, hasMore) => (
                <ApplicationHistory {...props} history={entries} hasMore={hasMore} />
              )}
            </PagedContent>
          </Section>
          {page.loaded !== false && page.entries.length > 0 && (
            <ApplicationAuditHistory history={page.entries} onInspect={open} />
          )}
        </Sections>
      </div>
      {selected && (
        <RecordedChange
          entry={selected}
          rootRef={rootRef}
          headingRef={changeHeadingRef}
          onBack={back}
        />
      )}
    </>
  );
};
