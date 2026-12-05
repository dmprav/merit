import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  ClientOnly,
  HeadContent,
  Outlet,
  Scripts,
  useRouterState,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { createMessages, MessagesProvider, type LocaleSettings } from "@merit/i18n";
import type { AccessRequestService } from "@merit/organizations/api";
import type { workspaceHomeLocation } from "@merit/product/links";
import { reportError } from "@merit/telemetry/errors";
import { Link } from "@merit/ui/link";
import { StateMessage } from "@merit/ui/state-message";
import { Toasts } from "@merit/ui/toast";

import { ShellAnalyticsProvider } from "./analytics";
import { appMessages } from "./messages";
import localStyles from "./root.module.css";
import stylesheet from "./style.css?url";

// Zod's browser JIT calls `new Function`. This classic script runs before module scripts,
// so the enforced nonce policy can omit 'unsafe-eval'.
const zodJitless = "globalThis.__zod_globalConfig={jitless:true}";

const DevelopmentTools = import.meta.env.DEV
  ? lazy(() => import("../development/development-tools"))
  : null;

const clerkKey: unknown = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
const publishableKey =
  !import.meta.env.MERIT_LOCAL_WORKSPACE && typeof clerkKey === "string" && clerkKey;
const AccountProvider = lazy(() =>
  import("./account-provider").then(({ AccountProvider }) => ({ default: AccountProvider })),
);

const NotFound = () => {
  const { t } = useTranslation("app");

  return (
    <main className={localStyles.fallback}>
      <StateMessage
        title={t("notFound")}
        actions={
          <Link href="/" variant="standalone">
            {t("back")}
          </Link>
        }
      />
    </main>
  );
};

const PageError = ({ error }: ErrorComponentProps) => {
  const { t } = useTranslation("app");

  useEffect(() => {
    reportError(error, { surface: "web", operation: "root.errorBoundary" });
  }, [error]);

  return (
    <main className={localStyles.fallback}>
      <StateMessage
        title={t("error.title")}
        description={t("error.description")}
        actions={
          <Link href="/" variant="standalone">
            {t("back")}
          </Link>
        }
      />
    </main>
  );
};

const Root = ({ children }: { children: ReactNode }) => {
  const { locale } = Route.useRouteContext();
  // Theme the document from the server render onward so portaled controls inherit the page palette.
  const productTheme = useRouterState({
    select: (state) => state.matches.some((match) => match.staticData.documentTheme === "product"),
  });
  const activatesAccount = useRouterState({
    select: (state) => state.matches.some((match) => match.staticData.activateAccountProvider),
  });

  // Keep watching for account changes across public navigation once activated.
  const [accountActivated, setAccountActivated] = useState(activatesAccount);
  useEffect(() => {
    if (activatesAccount) {
      setAccountActivated(true);
    }
  }, [activatesAccount]);

  return (
    <html lang={locale.language} dir="ltr" data-product-theme={productTheme ? "" : undefined}>
      <head>
        <HeadContent />
      </head>
      <body>
        <MessagesProvider messages={appMessages} locale={locale}>
          <ShellAnalyticsProvider>
            {publishableKey && (activatesAccount || accountActivated) ? (
              <Suspense>
                <AccountProvider publishableKey={publishableKey}>{children}</AccountProvider>
              </Suspense>
            ) : (
              children
            )}
          </ShellAnalyticsProvider>
          <Toasts />
          {DevelopmentTools && (
            <ClientOnly>
              <Suspense>
                <DevelopmentTools />
              </Suspense>
            </ClientOnly>
          )}
        </MessagesProvider>
        <Scripts />
      </body>
    </html>
  );
};

export const Route = createRootRouteWithContext<{
  queryClient: QueryClient;
  requestAccess: AccessRequestService["requestAccess"];
  workspaceHomeLocation: typeof workspaceHomeLocation;
  locale: LocaleSettings;
}>()({
  head: ({ match: { context } }) => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Merit" },
      {
        name: "description",
        content: createMessages(appMessages, context.locale).t("app:description"),
      },
    ],
    links: [
      { rel: "stylesheet", href: stylesheet },
      { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
    ],
    scripts: [{ children: zodJitless }],
  }),
  shellComponent: Root,
  component: Outlet,
  notFoundComponent: NotFound,
  errorComponent: PageError,
});
