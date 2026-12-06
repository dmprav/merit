import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";

import { createQueryClient } from "@merit/query";
import type { PageSource } from "@merit/query/contracts";
import { Toasts } from "@merit/ui/toast";

import type { ContactApplication } from "../contracts";
import { ContactsMessagesProvider } from "../messages";
import { ContactApplications } from "./contact-applications";

const application = (publicId: string, round: string): ContactApplication => ({
  publicId,
  title: "Community programme",
  roundTitle: round,
  relationships: ["applicant_contact", "review_requested", "assessment_recorded"],
});

const show = (read: PageSource<ContactApplication>["read"], queryKey: string) =>
  render(
    <QueryClientProvider client={createQueryClient()}>
      <ContactsMessagesProvider>
        <ContactApplications
          source={{ queryKey: [queryKey], read }}
          renderApplicationLink={(item, children) => (
            <a href={`/applications/${item.publicId}`}>{children}</a>
          )}
        />
        <Toasts />
      </ContactsMessagesProvider>
    </QueryClientProvider>,
  );

it("lists real application links on open and retries more without losing earlier links", async () => {
  const read = vi
    .fn<PageSource<ContactApplication>["read"]>()
    .mockResolvedValueOnce({
      entries: [application("k7m2p9x4n6rt", "Community grants 2025")],
      nextCursor: "k7m2p9x4n6rt",
    })
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({
      entries: [
        {
          ...application("m7m2p9x4n6rt", "Community grants 2026"),
          relationships: ["assessment_recorded"],
        },
      ],
      nextCursor: null,
    });
  show(read, "applications");
  const user = userEvent.setup();

  expect(await screen.findByRole("link", { name: /Community programme/ })).toHaveAttribute(
    "href",
    "/applications/k7m2p9x4n6rt",
  );
  expect(screen.getByRole("link")).toHaveAccessibleName(
    "Community programme Contact for the applicant, Asked to review, Provided an assessment in Community grants 2025",
  );
  await user.click(screen.getByRole("button", { name: "Load more applications" }));
  const failure = await screen.findByRole("alertdialog", {
    name: "Applications could not be loaded.",
  });
  expect(screen.getByRole("link")).toBeVisible();
  await user.click(within(failure).getByRole("button", { name: "Try again" }));

  await waitFor(() =>
    expect(screen.getAllByRole("link", { name: /Community programme/ })).toHaveLength(2),
  );
  expect(screen.getAllByRole("link")[1]).toHaveAttribute("href", "/applications/m7m2p9x4n6rt");
  expect(screen.getAllByRole("link")[1]).toHaveAccessibleName(
    "Community programme Provided an assessment in Community grants 2026",
  );
  expect(screen.queryByRole("button", { name: "Load more applications" })).not.toBeInTheDocument();
  expect(read.mock.calls.map((call) => call[0])).toEqual([
    undefined,
    "k7m2p9x4n6rt",
    "k7m2p9x4n6rt",
  ]);
});

it("keeps the initial failed read's retry mounted and focused until the page settles", async () => {
  let reject!: (reason: Error) => void;
  let resolve!: (page: { entries: ContactApplication[]; nextCursor: null }) => void;
  const read = vi
    .fn<PageSource<ContactApplication>["read"]>()
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
  show(read, "empty-applications");
  const user = userEvent.setup();

  expect(await screen.findByText("Loading applications…")).toHaveAttribute("role", "status");
  reject(new Error("Offline"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Applications could not be loaded.");
  const retry = screen.getByRole("button", { name: "Try again" });
  await user.click(retry);
  expect(screen.getByRole("button", { name: "Try again" })).toBe(retry);
  expect(retry).toHaveAttribute("aria-disabled", "true");
  expect(retry).toHaveFocus();
  act(() => resolve({ entries: [], nextCursor: null }));
  expect(await screen.findByText("No related applications")).toBeVisible();
});

it("removes previously loaded application links when the next page denies access", async () => {
  const read = vi
    .fn<PageSource<ContactApplication>["read"]>()
    .mockResolvedValueOnce({
      entries: [{ ...application("k7m2p9x4n6rt", "Private round"), title: "Private application" }],
      nextCursor: "next",
    })
    .mockResolvedValueOnce(null);
  show(read, "denied-applications");
  const user = userEvent.setup();

  expect(await screen.findByRole("link", { name: /Private application/ })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Load more applications" }));
  expect(await screen.findByText("These applications are no longer available.")).toBeVisible();
  expect(screen.queryByRole("link", { name: /Private application/ })).not.toBeInTheDocument();
});
