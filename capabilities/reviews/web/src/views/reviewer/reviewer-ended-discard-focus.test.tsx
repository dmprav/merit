import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vite-plus/test";

import { GrantmakingMessagesProvider } from "../../testing/providers";
import { ReviewerScreen } from "./reviewer-screen";
import { reviewerPage, reviewerTransport } from "./reviewer.story-fixtures.tsx";

it("keeps keyboard focus on the page after a reviewer discards an assessment retained by an ended round", async () => {
  const page = reviewerPage();
  const draft = { ...page.draft!.content, reasoning: "Written while the round was ending." };
  render(
    <GrantmakingMessagesProvider>
      <ReviewerScreen
        initial={page}
        data={reviewerTransport(page, "ordinary")}
        session={{ error: "roundEnded", draft }}
      />
    </GrantmakingMessagesProvider>,
  );
  const user = userEvent.setup();

  const retained = within(screen.getByRole("region", { name: "Unsaved assessment" }));
  await user.click(retained.getByRole("button", { name: "Discard draft" }));
  expect(screen.queryByRole("region", { name: "Unsaved assessment" })).not.toBeInTheDocument();

  // The notice and its Discard button are gone; focus must move to something that remains
  // (as intake #751 and preparation #767 do), not fall back to <body>.
  await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(document.activeElement).not.toBe(document.body);
});
