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
  return (
    <PanelSection title={t("aiSettings.title")}>
      <Stack gap={3}>
        <Text as="p" variant="supporting">
          {t("aiSettings.disclosure")}
        </Text>
        {settings.data ? (
          <>
            <Text as="p" variant="supporting">
              {t(
                settings.data.enabled
                  ? "aiSettings.on"
                  : settings.data.configured || settings.data.reviewConfigured
                    ? "aiSettings.off"
                    : "aiSettings.unconfigured",
              )}
            </Text>
            <Button
              variant="secondary"
              isDisabled={
                consent.isPending ||
                (!settings.data.enabled &&
                  !settings.data.configured &&
                  !settings.data.reviewConfigured)
              }
              onPress={() => consent.mutate(!settings.data.enabled)}
            >
              {t(settings.data.enabled ? "aiSettings.disable" : "aiSettings.enable")}
            </Button>
          </>
        ) : settings.isError ? (
          <Button variant="quiet" onPress={() => void settings.refetch()}>
            {t("aiSettings.reload")}
          </Button>
        ) : (
          <Text as="p" variant="supporting">
            {t("aiSettings.loading")}
          </Text>
        )}
        {consent.isError && <p role="alert">{t("aiSettings.saveError")}</p>}
      </Stack>
    </PanelSection>
  );
};
