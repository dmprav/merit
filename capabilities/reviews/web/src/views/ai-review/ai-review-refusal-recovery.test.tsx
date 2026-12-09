import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";

import type { AiReviewData } from "../../contracts/ai-review";
import { aiReviewDataFixture } from "../../testing/ai-review.fixtures";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { AiReviewOverview } from "./ai-review-overview";
import { useAiReviewWork } from "./use-ai-review-work";

const Overview = ({ data }: { data: AiReviewData }) => {
  const work = useAiReviewWork(data);
  return work && <AiReviewOverview work={work} onSelect={work.reading.open} />;
};

const show = (data: AiReviewData) =>
  render(<Overview data={data} />, { wrapper: GrantmakingMessagesProvider });

it.each([
  [
    "rate_limited",
    { status: "not_available", availability: "rate_limited", retryAt: "2020-01-01T00:00:00Z" },
  ],
  ["too_large", { status: "not_available", availability: "too_large" }],
] as const)(
  "offers a way back to Run without leaving the application after a run-time %s refusal",
  async (_, refusal) => {
    const user = userEvent.setup();
    const data = aiReviewDataFixture({
      run: vi.fn<AiReviewData["run"]>().mockResolvedValue(refusal),
    });
    const { rerender } = show(data);

    await user.click(screen.getByRole("button", { name: "Run AI review" }));
    expect(await screen.findByRole("status")).toBeVisible();

    // The application's query reads the page again (an edit was saved, or the limit window passed).
    rerender(<Overview data={{ ...data }} />);

    expect(screen.getByRole("button", { name: /^(Run|Refresh)/ })).toBeVisible();
  },
);
