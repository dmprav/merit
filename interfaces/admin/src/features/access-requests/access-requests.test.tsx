import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import { createQueryClient } from "@merit/query";

import { AdminMessages } from "../../app/messages";
import { AccessRequests } from "./access-requests";
import type { AccessRequestsResult } from "./contracts";

vi.mock("./data/server/access-requests.functions", () => ({
  readAccessRequests: vi.fn(),
  reviewAccessRequest: vi.fn(),
}));

const requestedAt = new Date("2026-11-09T10:00:00Z");

const row = (email: string, reviewedAt: Date | null) => ({
  email,
  requestedAt,
  reviewedAt,
  reviewedBy: reviewedAt ? "operator" : null,
});

const page = (requests: ReturnType<typeof row>[]): AccessRequestsResult => ({
  status: "ok",
  value: { requests, nextCursor: null },
});

it("shows a request that a later page returns as reviewed once, after the new rows", () => {
  const reviewed = new Date("2026-11-11T10:00:00Z");
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AccessRequests
        initialData={{
          pages: [
            page([row("leah@example.test", null), row("omar@example.test", null)]),
            page([row("leah@example.test", reviewed)]),
          ],
          pageParams: [null, null],
        }}
      />
    </QueryClientProvider>,
    { wrapper: AdminMessages },
  );

  const rows = screen.getAllByRole("row").slice(1);
  expect(rows).toHaveLength(2);
  expect(within(rows[0]!).getByText("omar@example.test")).toBeVisible();
  expect(within(rows[0]!).getByText("New")).toBeVisible();
  expect(within(rows[1]!).getByText("leah@example.test")).toBeVisible();
  expect(within(rows[1]!).getByText("Reviewed")).toBeVisible();
});
