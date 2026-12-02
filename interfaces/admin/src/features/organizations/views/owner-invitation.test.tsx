import { render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { formatTimestamp } from "@merit/i18n/format";

import { AdminMessages, AdminReadTime } from "../../../app/messages";
import { invitation } from "./invitation.fixtures";
import { InvitationSummary } from "./owner-invitation";

const show = (props: Parameters<typeof InvitationSummary>[0]) =>
  render(
    <AdminMessages>
      <InvitationSummary {...props} />
    </AdminMessages>,
  );

const terms = () => screen.queryAllByRole("term").map((term) => term.textContent);

it("shows the recipient, sending result, and expiry while an owner invitation is pending", () => {
  show({ invitation });

  expect(screen.getByText("Owner invitation pending")).toBeVisible();
  expect(terms()).toEqual(["Recipient", "Invitation email", "Expires"]);
  expect(screen.getAllByRole("definition").map((value) => value.textContent)).toEqual([
    invitation.email,
    "Email accepted by sender",
    formatTimestamp("2099-11-08T12:00:00Z", "en-GB"),
  ]);
});

it.each([
  [
    "failed",
    "Email could not be sent",
    "Email could not be sent. Resend the invitation to try again.",
  ],
  [
    "pending",
    "Email sending unconfirmed",
    "Email sending is not confirmed. You can resend the invitation.",
  ],
] as const)("explains %s sending and keeps the expiry", (delivery, status, help) => {
  show({ invitation: { ...invitation, delivery } });

  expect(screen.getByText("Owner invitation pending")).toBeVisible();
  expect(screen.getByText(status, { exact: true })).toBeVisible();
  expect(screen.getByText(help)).toBeVisible();
  expect(screen.getByText(formatTimestamp("2099-11-08T12:00:00Z", "en-GB"))).toBeVisible();
});

it("asks for a new invitation after expiry, including when sending also failed", () => {
  const { rerender } = show({
    invitation: { ...invitation, expiresAt: new Date("2020-01-01") },
  });

  expect(screen.getByText("Invitation expired")).toBeVisible();
  expect(screen.getByText(formatTimestamp("2020-01-01T00:00:00Z", "en-GB"))).toBeVisible();
  expect(
    screen.getByText(
      "This invitation can no longer be accepted. Send a new invitation to continue onboarding.",
    ),
  ).toBeVisible();

  rerender(
    <AdminMessages>
      <InvitationSummary
        invitation={{ ...invitation, expiresAt: new Date("2020-01-01"), delivery: "failed" }}
      />
    </AdminMessages>,
  );

  expect(
    screen.getByText("Email could not be sent. Resend the invitation to try again."),
  ).toBeVisible();
});

it("shows when the owner joined", () => {
  show({ invitation: { ...invitation, acceptedAt: new Date("2026-11-02T12:00:00Z") } });

  expect(screen.getByText("Owner joined")).toBeVisible();
  expect(screen.getByText("The initial owner invitation was accepted.")).toBeVisible();
  expect(terms()).toEqual(["Recipient", "Joined"]);
  expect(screen.getAllByRole("definition").map((value) => value.textContent)).toEqual([
    invitation.email,
    formatTimestamp("2026-11-02T12:00:00Z", "en-GB"),
  ]);
});

it("asks for an owner after revocation or when no invitation exists", () => {
  const { rerender } = show({
    invitation: { ...invitation, revokedAt: new Date("2026-11-02T12:00:00Z") },
  });

  expect(screen.getByText("Needs an owner")).toBeVisible();
  expect(
    screen.getByText("Invite the first owner to establish responsibility for this workspace."),
  ).toBeVisible();
  expect(terms()).toEqual(["Previous recipient"]);
  expect(screen.getByRole("definition")).toHaveTextContent(invitation.email);

  rerender(
    <AdminMessages>
      <InvitationSummary invitation={null} />
    </AdminMessages>,
  );

  expect(screen.queryByRole("term")).not.toBeInTheDocument();
});

it("shows an existing owner without onboarding warnings from an old invitation", () => {
  show({
    hasOwner: true,
    invitation: { ...invitation, expiresAt: new Date("2020-01-01"), delivery: "failed" },
  });

  expect(screen.getByText("Owner joined")).toBeVisible();
  expect(screen.getByText("The initial owner invitation was accepted.")).toBeVisible();
  expect(screen.getByText(invitation.email)).toBeVisible();
  expect(screen.getByText("Email could not be sent", { exact: true })).toBeVisible();
  expect(screen.getByText(formatTimestamp("2020-01-01T00:00:00Z", "en-GB"))).toBeVisible();
  expect(
    screen.queryByText("Email could not be sent. Resend the invitation to try again."),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText(
      "This invitation can no longer be accepted. Send a new invitation to continue onboarding.",
    ),
  ).not.toBeInTheDocument();
});

it("omits the status badge without hiding the invitation record", () => {
  show({ showStatus: false, invitation: { ...invitation, delivery: "failed" } });

  expect(screen.queryByText("Owner invitation pending")).not.toBeInTheDocument();
  expect(screen.getByText(invitation.email)).toBeVisible();
  expect(screen.getByText("Email could not be sent", { exact: true })).toBeVisible();
  expect(
    screen.getByText("Email could not be sent. Resend the invitation to try again."),
  ).toBeVisible();
});

it("uses the time of the route read when an invitation expires before hydration", () => {
  const screenAtRead = (
    <AdminMessages>
      <AdminReadTime value={Date.parse("2019-12-31T23:59:59Z")}>
        <InvitationSummary invitation={{ ...invitation, expiresAt: new Date("2020-01-01") }} />
      </AdminReadTime>
    </AdminMessages>
  );
  const container = document.createElement("div");
  container.innerHTML = renderToString(screenAtRead);
  expect(container).toHaveTextContent("Owner invitation pending");
  render(screenAtRead, { container, hydrate: true });
  expect(container).toHaveTextContent("Invitation expired");
});
