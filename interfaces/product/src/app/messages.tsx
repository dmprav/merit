import type { ReactNode } from "react";

import { en as contacts } from "@merit/contacts-web/messages";
import { grantmakingMessages } from "@merit/grantmaking-web/messages";
import { createMessages, MessagesProvider, type LocaleSettings } from "@merit/i18n";
import { en as team } from "@merit/organizations-web/messages";

import { en as meritAi } from "../features/merit-ai/messages.en";
import { en as onboarding } from "../features/workspace/onboarding-messages.en";
import { en as web } from "./messages.en";

export const webMessages = { web, ...grantmakingMessages, onboarding, meritAi, team, contacts };

export const webTranslator = (locale: LocaleSettings) =>
  createMessages(webMessages, locale).getFixedT(locale.language, [
    "web",
    "common",
    "team",
    "contacts",
    "onboarding",
    "meritAi",
  ]);

export const grantWorkPageHead = (
  locale: LocaleSettings,
  page:
    | { navigation: "navigation.activity" | "navigation.applications" }
    | { title: string | undefined; fallback: "page.workspace" | "page.round" | "page.contact" },
) => {
  const t = webTranslator(locale);

  const formatTitle = (title: string) => t("common:pageTitle", { title });

  const title =
    "navigation" in page
      ? formatTitle(t(page.navigation))
      : page.title
        ? formatTitle(page.title)
        : t(page.fallback);
  return { meta: [{ title }] };
};

declare module "@merit/i18n/core" {
  interface Messages {
    web: typeof web;
    onboarding: typeof onboarding;
    meritAi: typeof meritAi;
  }
}

export const WebMessagesProvider = ({ children }: { children: ReactNode }) => {
  return <MessagesProvider messages={webMessages}>{children}</MessagesProvider>;
};
