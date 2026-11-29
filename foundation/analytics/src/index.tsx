import { createContext, useContext, type ReactNode } from "react";

type BrowserEvent =
  | [event: "demo_started", properties: { guided: boolean; fresh: boolean }]
  | [event: "demo_reset" | "access_request_submitted"];

export type AnalyticsClient = {
  pageView: (path?: string) => void;
  track: (...event: BrowserEvent) => void;
  reset: () => void;
};

export const noopAnalytics: AnalyticsClient = {
  pageView: () => {},
  track: () => {},
  reset: () => {},
};

export { sanitizeAnalyticsPath } from "@merit/telemetry/routes";

const AnalyticsContext = createContext<AnalyticsClient>(noopAnalytics);

export const AnalyticsProvider = ({
  client = noopAnalytics,
  children,
}: {
  client?: AnalyticsClient;
  children: ReactNode;
}) => <AnalyticsContext value={client}>{children}</AnalyticsContext>;

export const useAnalytics = () => useContext(AnalyticsContext);
