import { type ReactNode, type ComponentProps, type Ref } from "react";

import type { IntakeState } from "@merit/applications-web/contracts";
import { type ApplicationIntake, type IntakeSession } from "@merit/applications-web/work";
import type { DecisionVersion } from "@merit/decisions/domain";
import type {
  ApplicationRoundContext,
  ApplicationView as Application,
} from "@merit/grantmaking/api";
import { type AiReviewWork } from "@merit/reviews-web/ai-review";
import type { ReviewData } from "@merit/reviews-web/contracts";
import type { AiReviewData } from "@merit/reviews-web/contracts/ai-review";
import { type ReviewWorkspace } from "@merit/reviews-web/work";

import { type useApplicationNavigation } from "./use-application-navigation";

export type ApplicationViewProps = {
  readOnly?: boolean;
  application: Application;
  round: ApplicationRoundContext;
  navigation?: ReactNode;
  editor?: ReactNode;
  editorCloseAction?: ReactNode;
  intake?: IntakeSession;
  reviewData?: ReviewData | null;
  aiReviewData?: AiReviewData | null;
  intakeState?: IntakeState;
  recommendationAction?: ReactNode;
  /** The committee's decision versions, newest first, shown above the recommendation. */
  decisionVersions?: readonly DecisionVersion[];
  decisionAction?: ReactNode;
  recommendationHeadingRef?: Ref<HTMLHeadingElement>;
  decisionHeadingRef?: Ref<HTMLHeadingElement>;
  recoveryActions?: { recommendation?: ReactNode; decision?: ReactNode };
  /** Names the open editor in the work pane; the recommendation unless another is open. */
  editorTitle?: string;
  /** Labels the jump to the open editor; the recommendation's unless another is open. */
  editorJumpLabel?: string;
  tab?: "evidence" | "reviews";
  onTabChange?: (tab: "evidence" | "reviews") => void;
};

export type ApplicationLayoutProps = ApplicationViewProps & {
  locked: boolean;
  content: Parameters<ComponentProps<typeof ApplicationIntake>["children"]>[0];
  state: ReturnType<typeof useApplicationNavigation>;
  history: NonNullable<IntakeState["history"]>;
  review: ReviewWorkspace;
  aiReview: AiReviewWork | null;
};
