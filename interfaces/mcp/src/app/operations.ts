import type { WorkspaceToolOperations } from "@merit/grantmaking-ai/workspace";
import type { DemoOperations } from "@merit/organizations-ai/demo";
import type { AiReviewRunOperations } from "@merit/reviews-ai/manager";

export type McpOperations = WorkspaceToolOperations & {
  reviews: AiReviewRunOperations;
  demo: DemoOperations;
};
