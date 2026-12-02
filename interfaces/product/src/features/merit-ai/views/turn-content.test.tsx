import { render, screen } from "@testing-library/react";
import { expect, it } from "vite-plus/test";

import { TurnContent, type TurnActions } from "./turn-content";

const actions: TurnActions = {
  isLive: true,
  isSettled: false,
  openProposal: undefined,
  recording: null,
  decisionFailed: false,
  onApprove: () => {},
  onDecline: () => {},
  onChoose: () => {},
};

const turn = (content: string) => ({
  id: "answer",
  author: "assistant" as const,
  parts: [{ type: "text" as const, content }],
});

it("keeps a growing answer paragraph in the document", () => {
  const { rerender } = render(
    <TurnContent
      turn={turn("Version 2 raises the request from €18,000 to €22,000")}
      actions={actions}
    />,
  );
  const paragraph = screen.getByText(/Version 2 raises the request from €18,000 to €22,000/);

  rerender(
    <TurnContent
      turn={turn(
        "Version 2 raises the request from €18,000 to €22,000. The extra €4,000 is for a venue.",
      )}
      actions={actions}
    />,
  );

  expect(paragraph).toBeVisible();
  expect(paragraph).toHaveTextContent("The extra €4,000");
});
