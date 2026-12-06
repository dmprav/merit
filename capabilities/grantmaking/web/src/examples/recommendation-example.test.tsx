import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vite-plus/test";

import { RecommendationExample } from "./recommendation-example";

it("shows the saved recommendation beside the draft and saves in memory", async () => {
  render(<RecommendationExample />);

  const edit = await screen.findByRole("button", {
    name: "Edit recommendation for Neighbour Table",
  });
  await waitFor(() => expect(edit).toBeEnabled());
  fireEvent.click(edit);

  const saved = await screen.findByRole("region", { name: "Saved recommendation" });
  expect(within(saved).getByText("Fund")).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Your recommendation" })).toBeInTheDocument();

  fireEvent.change(screen.getByRole("textbox", { name: /^Reasoning/ }), {
    target: { value: "Wait for the next round." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save recommendation" }));

  await waitFor(() => expect(screen.queryByRole("form")).not.toBeInTheDocument());
  expect(screen.queryByRole("region", { name: "Saved recommendation" })).not.toBeInTheDocument();
  expect(screen.getByText("Wait for the next round.", { exact: true })).toBeInTheDocument();
});
