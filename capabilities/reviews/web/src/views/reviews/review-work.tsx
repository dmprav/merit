import type { ReactNode } from "react";

import type { ReviewProps, ReviewApplication } from "../../contracts/reviews";
import { EditableReviewWork } from "./editing/editable-review-work";
import { ReviewContent } from "./reading/review-content";
import { useReviewReading, type ReviewReading } from "./reading/use-review-reading";

export { ReviewOverview } from "./reading/review-overview";

export type ReviewWorkspace = {
  content: (onInspectVersion?: (version: ReviewApplication["version"]) => void) => ReactNode;
  reading: Pick<ReviewReading, "openReview" | "showAll" | "registerTrigger" | "heading">;
  editor: ReactNode;
  feedback?: (focusReading?: () => void) => ReactNode;
  active: boolean;
  fill?: boolean;
  editorTitle?: string;
  editorCloseAction?: ReactNode;
  actions?: ReactNode;
};

export type ReviewWorkProps = ReviewProps & {
  children?: (workspace: ReviewWorkspace) => ReactNode;
  disabled?: boolean;
  readOnly?: boolean;
};

export const ReviewWork = (props: ReviewWorkProps) => {
  const reading = useReviewReading(props.selectedId);
  return props.data ? (
    <EditableReviewWork {...props} data={props.data} reading={reading} />
  ) : props.children ? (
    props.children({
      editor: null,
      active: false,
      reading,
      content: (onInspectVersion) => (
        <ReviewContent
          {...props}
          reading={reading}
          onInspectVersion={onInspectVersion ?? props.onInspectVersion}
        />
      ),
    })
  ) : (
    <ReviewContent
      application={props.application}
      round={props.round}
      reading={reading}
      onInspectVersion={props.onInspectVersion}
    />
  );
};
