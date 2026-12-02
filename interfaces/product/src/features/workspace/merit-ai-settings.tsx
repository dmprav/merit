import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { Button } from "@merit/ui/button";
import { Stack } from "@merit/ui/layout";
import { PanelSection } from "@merit/ui/panel-section";
import { Text } from "@merit/ui/text";

import { meritAiSettingsOptions, setMeritAiConsent } from "./data/merit-ai-settings";

export const MeritAiSettings = ({ slug }: { slug: string }) => {
  const { t } = useTranslation("web");
  const client = useQueryClient();
  const settings = useQuery(meritAiSettingsOptions(slug));
  const consent = useMutation({
    mutationFn: (enabled: boolean) => setMeritAiConsent(client, slug, enabled),
  });
  const configured = settings.data?.configured || settings.data?.reviewConfigured;
  const enabled = settings.data?.enabled;
  const unavailable = !configured && !enabled;
  const status = unavailable
    ? "aiSettings.unconfigured"
    : enabled
      ? "aiSettings.on"
      : "aiSettings.off";
  const fallback = settings.isError ? (
    <Button variant="quiet" onPress={() => void settings.refetch()}>
      {t("aiSettings.reload")}
    </Button>
  ) : (
    <Text as="p" variant="supporting">
      {t("aiSettings.loading")}
    </Text>
  );
  return (
    <PanelSection title={t("aiSettings.title")}>
      <Stack gap={3}>
        <Text as="p" variant="supporting">
          {t("aiSettings.disclosure")}
        </Text>
        {settings.data ? (
          <>
            <Text as="p" variant="supporting">
              {t(status)}
            </Text>
            <Button
              variant="secondary"
              isDisabled={consent.isPending || unavailable}
              onPress={() => consent.mutate(!enabled)}
            >
              {t(enabled ? "aiSettings.disable" : "aiSettings.enable")}
            </Button>
          </>
        ) : (
          fallback
        )}
        {consent.isError && <p role="alert">{t("aiSettings.saveError")}</p>}
      </Stack>
    </PanelSection>
  );
};
