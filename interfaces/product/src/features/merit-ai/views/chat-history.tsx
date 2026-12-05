import type { RefObject } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@merit/ui/button";
import { Stack } from "@merit/ui/layout";
import { Text } from "@merit/ui/text";

import type { MeritAiChat } from "../controllers/use-merit-ai-chat";

export const ChatHistory = ({
  select,
  closeHistory,
  history,
  disabled,
  firstHistoryAction,
}: Pick<MeritAiChat, "select" | "closeHistory"> & {
  history: NonNullable<MeritAiChat["history"]>;
  disabled: boolean;
  firstHistoryAction: RefObject<HTMLButtonElement | null>;
}) => {
  const { t } = useTranslation("meritAi");
  return (
    <Stack gap={2}>
      <Text as="strong" variant="emphasis">
        {t("recent")}
      </Text>
      {history.length === 0 && <p>{t("noHistory")}</p>}
      {history.map((item, index) => (
        <Button
          key={item.id}
          ref={index === 0 ? firstHistoryAction : undefined}
          variant="quiet"
          isDisabled={disabled}
          onPress={() => void select(item.id)}
        >
          {item.title || t("untitled")}
        </Button>
      ))}
      <Button
        ref={history.length === 0 ? firstHistoryAction : undefined}
        variant="secondary"
        onPress={closeHistory}
      >
        {t("back")}
      </Button>
    </Stack>
  );
};
