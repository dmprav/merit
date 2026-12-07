import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { formatCalendarDate } from "@merit/dates";
import {
  demoGuideChapterIds,
  type DemoGuide as DemoGuideData,
  type DemoGuideChapterId,
} from "@merit/grantmaking/api";
import { useLocaleSettings } from "@merit/i18n";
import { decodeMoney, formatMoney, type MoneyData } from "@merit/money";
import { Button } from "@merit/ui/button";
import { ConfirmationDialog } from "@merit/ui/confirmation-dialog";
import { PopoverDialog } from "@merit/ui/dialog";
import { Icon } from "@merit/ui/icon";
import { Inline, Stack } from "@merit/ui/layout";
import { Section, Sections } from "@merit/ui/sections";
import { Text } from "@merit/ui/text";

import { RoutedLink } from "../../../shared/routed-link";
import type { useDemoReset } from "../controllers/use-demo-reset";
import { demoGuideLocation } from "../demo-guide-location";
import styles from "./demo-tools.module.css";

type DemoToolsViewProps = {
  workspace: { slug: string; demoExpiresAt?: string | null };
  hydrated: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  guide?: DemoGuideData;
  loading: boolean;
  retry: () => void;
  reset: ReturnType<typeof useDemoReset>;
};

export const DemoToolsView = ({
  workspace,
  hydrated,
  open,
  setOpen,
  guide,
  loading,
  retry,
  reset,
}: DemoToolsViewProps) => {
  const { t } = useTranslation(["web", "fundingRounds", "common"]);

  return (
    <>
      <PopoverDialog
        title={t("fundingRounds:demo.guide")}
        isOpen={open}
        onOpenChange={setOpen}
        footer={
          <Inline gap={1}>
            <RoutedLink variant="quiet" alignment="start" to="/">
              <Icon name="exit" />
              {t("fundingRounds:demo.exit")}
            </RoutedLink>
            <Button
              variant="quiet"
              onPress={() => {
                reset.open();
                setOpen(false);
              }}
            >
              <Icon name="reset" />
              {t("fundingRounds:demo.reset")}
            </Button>
          </Inline>
        }
        trigger={
          <Button variant="secondary" isDisabled={!hydrated}>
            <Icon name="guide" />
            {t("fundingRounds:demo.guide")}
          </Button>
        }
      >
        {({ close }) => (
          <DemoGuide
            workspace={workspace}
            guide={guide}
            loading={loading}
            retry={retry}
            close={close}
          />
        )}
      </PopoverDialog>
      <ConfirmationDialog
        title={t("fundingRounds:demo.resetTitle")}
        description={t("demoWorkspace.resetDescription")}
        cancelLabel={t("fundingRounds:demo.keepChanges")}
        confirmLabel={t("fundingRounds:demo.reset")}
        pendingLabel={t("fundingRounds:demo.resetting")}
        intent="destructive"
        isOpen={reset.isOpen}
        onOpenChange={reset.setOpen}
        isPending={reset.pending}
        error={reset.failed ? t("demoWorkspace.resetError") : null}
        onConfirm={reset.confirm}
      />
    </>
  );
};

type FormattedFacts<K extends DemoGuideChapterId> = {
  [Key in keyof DemoGuideData["chapters"][K]["facts"]]: string;
};

type ChapterCopy<K extends DemoGuideChapterId> = (
  t: TFunction<"fundingRounds">,
  facts: FormattedFacts<K>,
) => { link: string; sentence: string };

/** Each chapter's copy; a new chapter fails to typecheck until its link and sentence exist. */
const chapterCopy: { [K in DemoGuideChapterId]: ChapterCopy<K> } = {
  whatChanged: (t, facts) => ({
    link: t("demoGuide.chapters.whatChanged.link"),
    sentence: t("demoGuide.chapters.whatChanged.sentence", facts),
  }),
  citedAiReading: (t) => ({
    link: t("demoGuide.chapters.citedAiReading.link"),
    sentence: t("demoGuide.chapters.citedAiReading.sentence"),
  }),
  commitWithinBudget: (t, facts) => ({
    link: t("demoGuide.chapters.commitWithinBudget.link"),
    sentence: t("demoGuide.chapters.commitWithinBudget.sentence", facts),
  }),
  seeTheTrail: (t) => ({
    link: t("demoGuide.chapters.seeTheTrail.link"),
    sentence: t("demoGuide.chapters.seeTheTrail.sentence"),
  }),
  howLastRoundClosed: (t, facts) => ({
    link: t("demoGuide.chapters.howLastRoundClosed.link"),
    sentence: t("demoGuide.chapters.howLastRoundClosed.sentence", facts),
  }),
};

/** Each amount a chapter's sentence names, formatted for the locale. */
const formatFacts = <Facts extends Record<string, MoneyData>>(facts: Facts, locale: string) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Object.fromEntries widens keys to string; every key comes from the chapter's own facts.
  Object.fromEntries(
    Object.entries(facts).map(([key, value]) => [key, formatMoney(decodeMoney(value), locale)]),
  ) as { [Key in keyof Facts]: string };

const DemoGuideChapter = <K extends DemoGuideChapterId>({
  id,
  workspaceSlug,
  chapter,
  close,
}: {
  id: K;
  workspaceSlug: string;
  chapter: DemoGuideData["chapters"][K];
  close: () => void;
}) => {
  const { t } = useTranslation("fundingRounds");
  const { formatLocale } = useLocaleSettings();
  const copy = chapterCopy[id](t, formatFacts(chapter.facts, formatLocale));
  return (
    <li>
      {chapter.destination ? (
        <RoutedLink
          variant="standalone"
          {...demoGuideLocation(workspaceSlug, chapter.destination)}
          onClick={close}
        >
          {copy.link}
        </RoutedLink>
      ) : (
        // A missing record keeps the chapter's label as text, so its sentence still has a title.
        <p className={styles.unavailableChapter}>
          <Text variant="missing">{copy.link}</Text>
        </p>
      )}
      <p>{copy.sentence}</p>
    </li>
  );
};

const DemoGuide = ({
  workspace,
  guide,
  loading,
  retry,
  close,
}: Pick<DemoToolsViewProps, "workspace" | "guide" | "loading" | "retry"> & {
  close: () => void;
}) => {
  const { t } = useTranslation(["web", "fundingRounds", "common"]);
  const { formatLocale } = useLocaleSettings();
  const missing =
    guide && demoGuideChapterIds.some((id) => guide.chapters[id].destination === null);
  return (
    <div>
      {workspace.demoExpiresAt && (
        <div className={styles.expiry}>
          <Text as="p" variant="caption">
            {t("demoWorkspace.expires", {
              date: formatCalendarDate(workspace.demoExpiresAt.slice(0, 10), formatLocale),
            })}
          </Text>
        </div>
      )}
      {/* The introduction leads into the guide's one section, a popover step below it. */}
      <Stack gap={6}>
        <p>{t("demoWorkspace.introduction.role")}</p>
        <Sections>
          <Section title={t("fundingRounds:demoGuide.title")}>
            <p>
              {guide?.meetingDate
                ? t("fundingRounds:demoGuide.opening", {
                    meetingDate: formatCalendarDate(guide.meetingDate, formatLocale),
                  })
                : t("fundingRounds:demoGuide.openingUndated")}
            </p>
            <div className={styles.tasks}>
              {loading ? (
                <p role="status">{t("demoWorkspace.loadingTasks")}</p>
              ) : guide ? (
                <Stack gap={2}>
                  <Stack as="ul" gap={2}>
                    {demoGuideChapterIds.map((id) => (
                      <DemoGuideChapter
                        key={id}
                        id={id}
                        workspaceSlug={workspace.slug}
                        chapter={guide.chapters[id]}
                        close={close}
                      />
                    ))}
                  </Stack>
                  {missing && (
                    <Stack gap={1}>
                      <p>{t("demoWorkspace.missingTasks")}</p>
                      <RoutedLink
                        variant="standalone"
                        to="/app/$workspaceSlug/rounds"
                        params={{ workspaceSlug: workspace.slug }}
                        onClick={close}
                      >
                        {t("demoWorkspace.exploreRounds")}
                      </RoutedLink>
                    </Stack>
                  )}
                </Stack>
              ) : (
                <Stack gap={1}>
                  <p role="status">{t("demoWorkspace.tasksError")}</p>
                  <Inline>
                    <Button variant="secondary" onPress={retry}>
                      {t("common:tryAgain")}
                    </Button>
                  </Inline>
                </Stack>
              )}
            </div>
          </Section>
        </Sections>
      </Stack>
    </div>
  );
};
