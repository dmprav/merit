import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";

import { fromMinorUnits } from "@merit/money";
import type { Recommendation } from "@merit/recommendations/domain";

import { GrantmakingMessagesProvider } from "../../testing/providers";
import { RecommendationJudgment } from "./recommendation-judgment";

const funded: Recommendation = {
  position: "Fund",
  allocation: fromMinorUnits(2400000n),
  reasoning: "Support weekly meals for the neighbourhood.",
  author: { name: "Alex Kim" },
  recorded: { date: "2027-01-10", applicationVersion: 2 },
};

const renderJudgment = (
  recommendation: Recommendation,
  props: { applicationVersion?: number; onInspectVersion?: (version: number) => void } = {},
) =>
  render(
    <RecommendationJudgment
      recommendation={recommendation}
      manager="Dana Reed"
      applicationVersion={2}
      {...props}
    />,
    { wrapper: GrantmakingMessagesProvider },
  );

it("shows the author, position, proposed amount and reasoning without a basis note for the current version", () => {
  renderJudgment(funded);

  expect(screen.getByText("Alex Kim")).toBeVisible();
  expect(screen.getByText("Fund")).toBeVisible();
  expect(screen.getByText("€24,000 proposed")).toBeVisible();
  expect(screen.getByText("Support weekly meals for the neighbourhood.")).toBeVisible();
  expect(screen.queryByText(/earlier submission|basis not known/)).not.toBeInTheDocument();
});

it("notes an earlier basis and offers to compare only where a handler exists", async () => {
  const user = userEvent.setup();
  const onInspectVersion = vi.fn();
  const { unmount } = renderJudgment(funded, { applicationVersion: 3 });

  expect(screen.getByText("Based on an earlier submission")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Compare changes" })).not.toBeInTheDocument();
  unmount();

  renderJudgment(funded, { applicationVersion: 3, onInspectVersion });
  await user.click(screen.getByRole("button", { name: "Compare changes" }));
  expect(onInspectVersion).toHaveBeenCalledExactlyOnceWith(2);
});

it("qualifies a recommendation with no recorded basis", () => {
  renderJudgment({ ...funded, recorded: undefined });

  expect(screen.getByText("Submission basis not known")).toBeVisible();
});

it("hides the amount of a deferral and falls back to the manager as author", () => {
  renderJudgment({
    ...funded,
    position: "Defer",
    allocation: fromMinorUnits(0n),
    author: undefined,
  });

  expect(screen.getByText("Defer")).toBeVisible();
  expect(screen.queryByText(/proposed/)).not.toBeInTheDocument();
  expect(screen.getByText("Dana Reed")).toBeVisible();
});
