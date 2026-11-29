import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";

import { MessagesProvider } from "@merit/i18n";

import { Toasts } from "../toast/toast";
import { PagedContent } from "./paged-content";

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <MessagesProvider messages={{}}>
    {children}
    <Toasts />
  </MessagesProvider>
);

it("offers the retry toast again when a retry of a failed page fails", async () => {
  const retry = vi.fn();
  const user = userEvent.setup();
  const view = (fetching: boolean) => (
    <PagedContent entries={["recent"]} loaded failed fetching={fetching} hasMore retry={retry}>
      {(entries) => <p>{entries.join(", ")}</p>}
    </PagedContent>
  );
  const { rerender } = render(view(false), { wrapper });

  await user.click(
    within(screen.getByRole("alertdialog")).getByRole("button", { name: "Try again" }),
  );
  rerender(view(true));
  expect(screen.getByRole("status")).toHaveTextContent("Loading history");
  rerender(view(false));

  expect(screen.getByRole("alertdialog", { name: "History could not be loaded." })).toBeVisible();
  expect(screen.getByText("recent")).toBeVisible();
});
