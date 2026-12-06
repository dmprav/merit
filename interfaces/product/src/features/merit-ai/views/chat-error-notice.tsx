import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useFormat } from "@merit/i18n/format";
import { Button } from "@merit/ui/button";
import { Notice } from "@merit/ui/notice";

import type { MeritAiChat } from "../controllers/use-merit-ai-chat";

/** The shared allowance is used up: when live requests can resume, and what a demo still offers. */
export const SharedLimit = ({
  retryAt,
  isDemo,
}: {
  retryAt: string | undefined;
  isDemo: boolean;
}) => {
  const { t } = useTranslation("meritAi");
  const { timestamp } = useFormat();
  return (
    <>
      {retryAt ? t("limit.resumeAt", { time: timestamp(retryAt) }) : t("limit.later")}
      {isDemo && ` ${t("limit.demo")}`}
    </>
  );
};

export const ErrorNotice = ({
  error,
  busy,
  recover,
  isDemo,
}: Pick<MeritAiChat, "error" | "busy" | "recover"> & { isDemo: boolean }) => {
  const { t } = useTranslation("meritAi");
  if (!error) {
    return null;
  }
  let message: ReactNode = t("unavailable");
  switch (error.status) {
    case "not_found":
    case "forbidden":
    case "signed_out":
      message = t("forbidden");
      break;
    case "consent_required":
      message = t("disabled");
      break;
    case "provider_unconfigured":
      message = t("unconfigured");
      break;
    case "rate_limited":
      message =
        error.reason === "conversation" ? (
          t("concurrent")
        ) : (
          <SharedLimit retryAt={error.retryAt} isDemo={isDemo} />
        );
      break;
    case "conflict":
      message = t("conflict");
      break;
  }
  return (
    <Notice
      tone="danger"
      appearance="inline"
      role="alert"
      actions={
        <Button variant="quiet" isDisabled={busy} onPress={recover}>
          {t("reopen")}
        </Button>
      }
    >
      {message}
    </Notice>
  );
};
