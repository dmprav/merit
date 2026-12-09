import { act, render, screen, within } from "@testing-library/react";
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
  ["Refresh", undefined],
  ["Retry this submission", "Running AI review…"],
] as const)(
  "keeps focus in the section when %s leaves with the unconfirmed notice",
  async (control, pendingRun) => {
    const user = userEvent.setup();
    let answer!: () => void;

    const pending = () =>
      new Promise<Awaited<ReturnType<AiReviewData["run"]>>>((resolve) => {
        answer = () => resolve({ status: "not_found" });
      });

    const run = vi
      .fn<AiReviewData["run"]>()
      .mockResolvedValueOnce({ status: "unavailable" })
      .mockImplementation(pending);
    const read = vi.fn<AiReviewData["read"]>().mockImplementation(pending);
    show(aiReviewDataFixture({ run, read }));

    await user.click(screen.getByRole("button", { name: "Run AI review" }));
    const alert = await screen.findByRole("alert");
    const button = within(alert).getByRole("button", { name: control });
    button.focus();
    await user.keyboard("{Enter}");

    // The notice and its buttons are gone while the request is out; focus must not fall to the body.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(document.body).not.toHaveFocus();
    if (pendingRun) {
      expect(screen.getByRole("button", { name: pendingRun })).toHaveFocus();
    }
    await act(async () => answer());
  },
);
