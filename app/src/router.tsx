import { createRouter } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { getGlobalStartContext } from "@tanstack/react-start";

import { defaultLocale } from "@merit/i18n";
import { workspaceHomeLocation } from "@merit/product/links";
import { createQueryClient } from "@merit/query";

import { requestAccess } from "./access-request.functions";
import { routeTree } from "./routeTree.gen";

export const getRouter = () => {
  const queryClient = createQueryClient();
  const router = createRouter({
    routeTree,
    ssr: { nonce: getGlobalStartContext()?.nonce },
    context: {
      queryClient,
      locale: defaultLocale,
      requestAccess: (data) => requestAccess({ data }),
      workspaceHomeLocation,
    },
    defaultPreloadStaleTime: 0,
    scrollRestoration: true,
    // Restore collection positions through return links as well as browser Back.
    getScrollRestorationKey: (location): string => {
      const [, params, route] = router.getMatchedRoutes(location.pathname);
      return !params["**"] && route?.options.staticData?.restoreScrollByUrl
        ? location.href
        : (location.state.__TSR_key ?? location.href);
    },
    // On desktop the page scrolls in the shell's main region rather than the window, and a contained
    // record scrolls its layout, side panel, or tab panel, depending on width.
    scrollToTopSelectors: [
      '[data-scroll-restoration-id="main"]',
      '[data-scroll-restoration-id="properties-layout"]',
      '[data-scroll-restoration-id="properties"]',
      '#main [role="tabpanel"]',
    ],
  });
  setupRouterSsrQueryIntegration({ router, queryClient });
  return router;
};

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }

  interface StaticDataRouteOption {
    documentTheme?: "product";
    activateAccountProvider?: boolean;
    restoreScrollByUrl?: boolean;
  }
}
