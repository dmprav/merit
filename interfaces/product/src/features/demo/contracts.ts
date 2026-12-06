import type { DemoGuide } from "@merit/grantmaking/api";

export type DemoState =
  | {
      status: "ready";
      workspaceSlug: string;
      expiresAt: string;
      guide: DemoGuide;
    }
  | { status: "empty" | "expired" | "unavailable" | "limited" };

export interface DemoServices {
  read: () => Promise<DemoState>;
  start: (input: { fresh: boolean; resetWorkspaceId?: string }) => Promise<{
    state: DemoState;
    cookie?: { token: string; expiresAt: Date };
  }>;
}

export type StartDemo = (input: {
  fresh: boolean;
  resetWorkspaceId?: string;
}) => Promise<DemoState>;
