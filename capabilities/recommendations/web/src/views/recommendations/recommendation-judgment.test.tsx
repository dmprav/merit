import { render, screen } from "@testing-library/react";
import { expect, it } from "vite-plus/test";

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
  props: { applicationVersion?: number } = {},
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

it("notes an earlier basis and offers no comparison without a handler", () => {
  renderJudgment(funded, { applicationVersion: 3 });

  expect(screen.getByText("Based on an earlier submission")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Compare changes" })).not.toBeInTheDocument();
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
