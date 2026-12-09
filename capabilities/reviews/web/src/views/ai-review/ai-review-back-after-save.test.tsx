import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it } from "vite-plus/test";

import type { AiReviewData } from "../../contracts/ai-review";
import {
  aiReviewDataFixture,
  aiReviewFixture,
  earlierAiReviewFixture,
} from "../../testing/ai-review.fixtures";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { AiReviewContent } from "./ai-review-content";
import { AiReviewOverview } from "./ai-review-overview";
import { useAiReviewWork } from "./use-ai-review-work";

const Page = ({ data, reloaded }: { data: AiReviewData; reloaded: Partial<AiReviewData> }) => {
  const [page, setPage] = useState(data);
  const work = useAiReviewWork({
    ...page,
    refresh: async () => setPage((current) => ({ ...current, ...reloaded })),
  });
  return (
    work && (
      <>
        <AiReviewOverview work={work} onSelect={work.reading.open} />
        <AiReviewContent work={work} />
      </>
    )
  );
};

it("returns focus to the overview's review after a newer run saves while one is open", async () => {
  const user = userEvent.setup();
  const reading = earlierAiReviewFixture({ id: "reading" });
  const newer = aiReviewFixture({ id: "newer" });
  let save!: () => void;

  const run: AiReviewData["run"] = (runId) =>
    new Promise((resolve) => {
      save = () => resolve({ status: "ok", run: { runId, state: "saved", review: newer } });
    });

  render(
    <Page
      data={aiReviewDataFixture({ reviews: [reading], run })}
      reloaded={{ reviews: [newer, reading] }}
    />,
    { wrapper: GrantmakingMessagesProvider },
  );

  // Start a run, then read the current latest review while it works.
  await user.click(screen.getByRole("button", { name: "Run again" }));
  await user.click(screen.getByRole("button", { name: /Merit AI/ }));
  const details = within(screen.getByRole("region", { name: "AI review details" }));
  await act(async () => save());

  await user.click(details.getByRole("button", { name: "Back to assessments" }));

  expect(screen.queryByRole("region", { name: "AI review details" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Merit AI/ })).toHaveFocus();
});
