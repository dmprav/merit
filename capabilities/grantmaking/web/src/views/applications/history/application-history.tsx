import { useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";

import { materialVersionSchema } from "@merit/applications/domain";
import { Attribution } from "@merit/ui/attribution";
import { Stack, Reading } from "@merit/ui/layout";
import { Notice } from "@merit/ui/notice";
import { Section, Sections } from "@merit/ui/sections";
import { Select } from "@merit/ui/select";
import { Timeline, TimelineEntry } from "@merit/ui/timeline";

import {
  applicationHistorySnapshots,
  comparedHistoryEntries,
  type ApplicationHistoryEntry,
  type HistorySnapshot,
} from "./application-history-model";
import styles from "./application-history.module.css";
import { HistoricalApplication, SnapshotComparison } from "./application-snapshots";

type ApplicationHistoryProps = {
  hasMore?: boolean;
  /** Focuses the version history's title when the reference pane opens it. */
  headingRef?: Ref<HTMLHeadingElement>;
  application: HistorySnapshot;
  history: readonly ApplicationHistoryEntry[];
  initialFromVersion?: number;
};

/** The version history section; `headingRef` lets the reference pane focus its title. */
const HistoryFrame = ({
  label,
  headingRef,
  children,
}: {
  label: string;
  headingRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}) => (
  <Section title={label} headingRef={headingRef}>
    <div className={styles.history}>
      <Stack gap={6}>{children}</Stack>
    </div>
  </Section>
);

type VersionPair = { from: number; to: number };

/** Compares the latest loaded pair, or the reviewed basis with the latest when one is given. */
const defaultVersionPair = (
  snapshots: readonly HistorySnapshot[],
  currentVersion: number,
  initialFromVersion: number | undefined,
): VersionPair => {
  const to = snapshots.at(-1)?.version ?? currentVersion;
  const from =
    initialFromVersion !== undefined && initialFromVersion !== to
      ? initialFromVersion
      : (snapshots.at(-2)?.version ?? currentVersion);
  return { from, to };
};

/** Key by application and requested basis when opening a different review's comparison. */
export const ApplicationHistory = ({
  application,
  history,
  initialFromVersion,
  hasMore = false,
  headingRef,
}: ApplicationHistoryProps) => {
  const { t } = useTranslation(["fundingRounds", "common"]);
  const missing = hasMore ? missingHistoryMessages.partial : missingHistoryMessages.complete;
  const snapshots = applicationHistorySnapshots(application, history);

  // Only the person's explicit choices are state; the default follows the loaded snapshots.
  const [chosen, setChosen] = useState<Partial<VersionPair>>({});
  const selection = {
    ...defaultVersionPair(snapshots, application.version, initialFromVersion),
    ...chosen,
  };

  const before = snapshots.find((snapshot) => snapshot.version === selection.from);
  const after = snapshots.find((snapshot) => snapshot.version === selection.to);

  const versionLabel = (version: number) =>
    t(version === application.version ? "history.currentVersion" : "history.version", { version });

  const entries = comparedHistoryEntries(history, selection.from, selection.to);
  if (
    snapshots.length < 2 &&
    (initialFromVersion === undefined || initialFromVersion === application.version)
  ) {
    return (
      <HistoryFrame label={t("history.title")} headingRef={headingRef}>
        <Notice tone="neutral">{t(missing.empty)}</Notice>
        <HistoricalApplication value={application} label={versionLabel(application.version)} />
      </HistoryFrame>
    );
  }

  const fromItems: { id: string; label: string }[] = snapshots.slice(0, -1).map((snapshot) => ({
    id: String(snapshot.version),
    label: versionLabel(snapshot.version),
  }));
  if (!fromItems.some((item) => item.id === String(selection.from))) {
    fromItems.push({
      id: String(selection.from),
      label: t(missing.version, {
        version: selection.from,
      }),
    });
  }

  const labels = { fromLabel: versionLabel(selection.from), toLabel: versionLabel(selection.to) };

  return (
    <HistoryFrame label={t("history.title")} headingRef={headingRef}>
      <div className={styles.controls}>
        <Select
          label={t("history.from")}
          selectedKey={String(selection.from)}
          items={fromItems}
          onSelectionChange={(key) => {
            const from = Number(key);
            if (from < selection.to) {
              setChosen({ ...chosen, from });
              return;
            }
            const to =
              snapshots.find((snapshot) => snapshot.version > from)?.version ?? selection.to;
            setChosen({ from, to });
          }}
        />
        <Select
          label={t("history.to")}
          selectedKey={String(selection.to)}
          items={snapshots
            .filter(
              (snapshot) => snapshot.version > selection.from || snapshot.version === selection.to,
            )
            .map((snapshot) => ({
              id: String(snapshot.version),
              label: versionLabel(snapshot.version),
            }))}
          onSelectionChange={(key) =>
            setChosen({ ...chosen, to: materialVersionSchema.parse(Number(key)) })
          }
        />
      </div>
      {!before || !after || selection.from >= selection.to ? (
        <>
          <Notice tone="neutral">
            {t(missing.selected, {
              version: !after ? selection.to : selection.from,
            })}
          </Notice>
          <Sections layout="columns">
            {before && <HistoricalApplication value={before} label={labels.fromLabel} />}
            {after && <HistoricalApplication value={after} label={labels.toLabel} />}
          </Sections>
        </>
      ) : (
        <>
          {entries.length > 0 && <RecordedUpdates entries={entries} />}
          <SnapshotComparison before={before} after={after} labels={labels} />
        </>
      )}
    </HistoryFrame>
  );
};

const RecordedUpdates = ({ entries }: { entries: readonly ApplicationHistoryEntry[] }) => {
  const { t } = useTranslation("fundingRounds");
  return (
    <Timeline label={t("history.recordedUpdates")}>
      {entries.flatMap((entry) => {
        if (!entry.before || !entry.after) {
          return [];
        }
        return (
          <TimelineEntry
            key={entry.revision}
            title={t("history.update", {
              from: entry.before.version,
              to: entry.after.version,
            })}
            attribution={
              <Attribution
                actor={entry.actor}
                provenance={entry.provenance}
                recordedAt={entry.recordedAt}
              />
            }
          >
            {entry.reason && (
              <Reading as="p" prose={false}>
                {entry.reason}
              </Reading>
            )}
          </TimelineEntry>
        );
      })}
    </Timeline>
  );
};

const missingHistoryMessages = {
  partial: {
    empty: "history.loadEarlierSnapshot",
    version: "history.unloadedVersion",
    selected: "history.loadEarlierSnapshot",
  },
  complete: {
    empty: "history.noEarlierSnapshot",
    version: "history.unavailableVersion",
    selected: "history.missingSnapshot",
  },
} as const;
