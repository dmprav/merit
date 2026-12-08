import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { materialVersionSchema } from "@merit/applications/domain";
import { defaultLocale } from "@merit/i18n";
import { createQueryClient } from "@merit/query";
import { reviewRevisionSchema } from "@merit/reviews/domain";

import { productRoute } from "../../../tests/product-route";
import { WebMessagesProvider } from "../../app/messages";
import { Route as contactRoute } from "../../routes/app/$workspaceSlug/contacts/$contactPublicId";
import { Route as contactsRoute } from "../../routes/app/$workspaceSlug/contacts/index";
import { Route as workspaceRoute } from "../../routes/app/$workspaceSlug/route";
import { readWorkspaces } from "../workspace/data/server/organization.functions";
import { readWorkspace } from "../workspace/data/server/workspace.functions";
import { WorkspaceContacts } from "./contacts-provider";
import {
  readContact,
  readContactApplications,
  readContacts,
} from "./data/server/contacts.functions";

vi.mock("./data/server/contacts.functions", () => ({
  readContact: vi.fn(),
  readContacts: vi.fn(),
  saveContact: vi.fn(),
  readContactApplications: vi.fn(),
}));
vi.mock("../workspace/data/server/organization.functions", () => ({
  readWorkspaces: vi.fn(),
}));
vi.mock("../workspace/data/server/workspace.functions", () => ({
  readWorkspace: vi.fn(),
}));

const workspace = {
  id: "alder",
  name: "Alder Foundation",
  slug: "alder",
  kind: "standard" as const,
  demoExpiresAt: null,
  role: "program_manager" as const,
  canWorkOnGrants: true,
  canViewTeam: true,
  canAssessGrants: true,
  administration: "owner" as const,
};

const sam = {
  id: "60000000-0000-4000-8000-000000000001",
  publicId: "k7m2p9x4n6rt",
  name: "Sam Morgan",
  email: "sam@example.test",
  affiliation: "Community group",
  archived: false,
  revision: 0,
};
const office = {
  id: "60000000-0000-4000-8000-000000000002",
  publicId: "m7m2p9x4n6rt",
  name: "",
  email: "office@example.test",
  affiliation: "",
  archived: true,
  revision: 2,
};
const contacts = [sam, office];

beforeEach(() => {
  vi.mocked(readWorkspace).mockReset().mockResolvedValue({ status: "ok", workspace });
  vi.mocked(readWorkspaces)
    .mockReset()
    .mockResolvedValue({
      status: "ok",
      value: [workspace],
      draftScope: "test-account",
      canAdminister: false,
    });
  vi.mocked(readContacts)
    .mockReset()
    .mockResolvedValue({
      status: "ok",
      workspaceName: "Alder Foundation",
      contacts: contacts.map((contact) => ({ ...contact, applicationTitles: [] })),
    });
  vi.mocked(readContactApplications)
    .mockReset()
    .mockResolvedValue({ status: "ok", applications: [], nextCursor: null });
  vi.mocked(readContact)
    .mockReset()
    .mockImplementation(async ({ data }) => {
      const contact = contacts.find((item) => item.publicId === data.publicId);
      return contact ? { status: "ok", contact } : { status: "not_found" };
    });
});

afterEach(() => vi.restoreAllMocks());

const renderContacts = async (path: string) => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const root = createRootRoute({
    component: () => (
      <WebMessagesProvider>
        <WorkspaceContacts>
          <Outlet />
        </WorkspaceContacts>
      </WebMessagesProvider>
    ),
  });
  const product = productRoute(root);
  // Wire the actual file routes as the generated route tree does in the host.
  workspaceRoute.update({
    getParentRoute: () => product,
    path: "/app/$workspaceSlug",
  } as Parameters<typeof workspaceRoute.update>[0]);
  contactsRoute.update({
    getParentRoute: () => workspaceRoute,
    path: "/contacts/",
  } as Parameters<typeof contactsRoute.update>[0]);
  contactRoute.update({
    getParentRoute: () => workspaceRoute,
    path: "/contacts/$contactPublicId",
  } as Parameters<typeof contactRoute.update>[0]);
  const queryClient = createQueryClient();
  const router = createRouter({
    context: { queryClient, locale: defaultLocale },
    routeTree: root.addChildren([
      product.addChildren([workspaceRoute.addChildren([contactsRoute, contactRoute])]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
    defaultPendingMinMs: 0,
  });
  await router.load();

  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, user: userEvent.setup() };
};

const pageTitle = (router: Awaited<ReturnType<typeof renderContacts>>["router"]) =>
  router.state.matches.at(-1)?.meta;

it("shows a contact's details under its name, titled by name", async () => {
  const { router } = await renderContacts("/app/alder/contacts/k7m2p9x4n6rt");

  expect(await screen.findByRole("heading", { level: 1, name: "Sam Morgan" })).toBeVisible();
  const breadcrumb = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
  expect(breadcrumb.getByRole("link", { name: "Contacts" })).toHaveAttribute(
    "href",
    "/app/alder/contacts",
  );
  expect(breadcrumb.getByText("Sam Morgan")).toBeVisible();
  const list = screen.getByRole("region", { name: "Details" }).querySelector("dl");
  expect(list).not.toHaveTextContent("Name");
  expect(list).toHaveTextContent("Emailsam@example.test");
  expect(list).toHaveTextContent("AffiliationCommunity group");
  expect(list).not.toHaveTextContent("Archived");
  expect(pageTitle(router)).toContainEqual({ title: "Sam Morgan · Merit" });
  expect(readContact).toHaveBeenCalledWith({
    data: { workspaceSlug: "alder", publicId: "k7m2p9x4n6rt" },
    signal: expect.any(AbortSignal) as unknown,
  });
});

it("lists the contact's applications as links and offers edit and archive actions", async () => {
  vi.mocked(readContactApplications).mockResolvedValue({
    status: "ok",
    applications: [
      {
        applicationId: "n7m2p9x4n6rt",
        roundId: "p7m2p9x4n6rt",
        title: "Neighbour Table",
        roundTitle: "Community grants 2026",
        relationships: ["applicant_contact", "review_requested", "assessment_recorded"],
        applicationVersion: materialVersionSchema.parse(1),
        intakeRevision: 0,
        reviewRevision: reviewRevisionSchema.parse(0),
        recommendationRevision: 0,
        decisionRevision: 0,
        intakeStatus: "in_preparation",
        withdrawn: false,
        requested: null,
        contactId: sam.id,
        hasWorkingRevision: false,
      },
    ],
    nextCursor: null,
  });
  const { user } = await renderContacts("/app/alder/contacts/k7m2p9x4n6rt");

  expect(await screen.findByRole("heading", { level: 2, name: "Applications" })).toBeVisible();
  expect(
    await screen.findByRole("link", {
      name: "Neighbour Table Contact for the applicant, Asked to review, Provided an assessment in Community grants 2026",
    }),
  ).toHaveAttribute("href", "/app/alder/applications/n7m2p9x4n6rt");
  expect(readContactApplications).toHaveBeenCalledWith({
    data: { workspaceSlug: "alder", contactId: sam.id, after: undefined },
    signal: expect.any(AbortSignal) as unknown,
  });

  await user.click(screen.getByRole("button", { name: "Actions for Sam Morgan" }));
  expect(screen.getByRole("menuitem", { name: "Edit contact details" })).toBeVisible();
  expect(screen.getByRole("menuitem", { name: "Archive" })).toBeVisible();
});

it("says when a contact has no applications", async () => {
  await renderContacts("/app/alder/contacts/k7m2p9x4n6rt");

  expect(await screen.findByText("No related applications")).toBeVisible();
});

it("names an email-only contact by email and marks missing details and archived status", async () => {
  const { router } = await renderContacts("/app/alder/contacts/m7m2p9x4n6rt");

  expect(
    await screen.findByRole("heading", { level: 1, name: "office@example.test" }),
  ).toBeVisible();
  const list = screen.getByRole("region", { name: "Details" }).querySelector("dl");
  expect(list).toHaveTextContent("AffiliationNot provided");
  expect(list).toHaveTextContent("StatusArchived");
  expect(pageTitle(router)).toContainEqual({ title: "office@example.test · Merit" });
});

it("conceals an unknown contact behind one fallback title", async () => {
  vi.mocked(readContact).mockResolvedValue({ status: "not_found" });
  const { router } = await renderContacts("/app/alder/contacts/000000000000");

  expect(await screen.findByRole("heading", { name: "Contact not available" })).toBeVisible();
  expect(
    screen.getByText(
      "This contact isn’t available to your account. It may have been removed or your access may have changed.",
    ),
  ).toBeVisible();
  expect(pageTitle(router)).toContainEqual({ title: "Contact · Merit" });
});

it.each(["sam-morgan", "K7M2P9X4N6RT", "k7m2p9x4n6rt-extra"])(
  "answers the malformed address %s as not found without asking the server",
  async (segment) => {
    const { router } = await renderContacts(`/app/alder/contacts/${segment}`);

    expect(await screen.findByRole("heading", { name: "Contact not available" })).toBeVisible();
    expect(pageTitle(router)).toContainEqual({ title: "Contact · Merit" });
    expect(readContact).not.toHaveBeenCalled();
  },
);

it("shows the unavailable state with the fallback title when the read fails", async () => {
  vi.mocked(readContact).mockResolvedValue({ status: "unavailable" });
  const { router } = await renderContacts("/app/alder/contacts/k7m2p9x4n6rt");

  expect(await screen.findByRole("heading", { name: "Contact could not be loaded" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  expect(pageTitle(router)).toContainEqual({ title: "Contact · Merit" });
});

it("returns to the directory's search and archived filter through Back and the breadcrumb", async () => {
  const { router, user } = await renderContacts("/app/alder/contacts");

  const table = () => screen.getByRole("table", { name: "Contacts" });

  await user.click(screen.getByRole("button", { name: "Filter" }));
  await user.click(screen.getByRole("button", { name: /Status/ }));
  await user.click(await screen.findByRole("option", { name: "Archived" }));
  await user.type(screen.getByRole("searchbox", { name: "Find a contact" }), " office ");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

  expect(router.state.location.search).toEqual({ q: "office", archived: true });
  expect(router.history.length).toBe(1);
  const link = within(table()).getByRole("link", { name: "office@example.test" });
  expect(link).toHaveAttribute("href", "/app/alder/contacts/m7m2p9x4n6rt?q=office&archived=true");

  await user.click(link);
  expect(
    await screen.findByRole("heading", { level: 1, name: "office@example.test" }),
  ).toBeVisible();
  await act(async () => router.history.back());

  expect(await screen.findByRole("table", { name: "Contacts" })).toHaveTextContent(
    "office@example.test",
  );
  expect(screen.getByRole("button", { name: /Find a contact: office/ })).toBeVisible();
  expect(screen.getByRole("button", { name: "Remove Archived filter" })).toBeVisible();
  expect(table()).not.toHaveTextContent("Sam Morgan");

  await user.click(within(table()).getByRole("link", { name: "office@example.test" }));
  await user.click(
    within(await screen.findByRole("navigation", { name: "Breadcrumb" })).getByRole("link", {
      name: "Contacts",
    }),
  );

  expect(await screen.findByRole("table", { name: "Contacts" })).toHaveTextContent(
    "office@example.test",
  );
  expect(router.state.location.search).toEqual({ q: "office", archived: true });
  expect(screen.getByRole("button", { name: "Remove Archived filter" })).toBeVisible();
});

it("keeps the caret and typed spaces while the trimmed search reaches the address", async () => {
  const { router, user } = await renderContacts("/app/alder/contacts?q=ofice");
  await user.click(screen.getByRole("button", { name: "Filter" }));
  const box = await screen.findByRole("searchbox", { name: "Find a contact" });

  await user.type(box, "f", { initialSelectionStart: 2, initialSelectionEnd: 2 });

  await waitFor(() => expect(router.state.location.search).toEqual({ q: "office" }));
  expect(box).toHaveValue("office");
  expect((box as HTMLInputElement).selectionStart).toBe(3);

  await user.clear(box);
  await user.type(box, " office ");
  await waitFor(() => expect(router.state.location.search).toEqual({ q: "office" }));
  expect(box).toHaveValue(" office ");

  // Search cleared from elsewhere, such as the Contacts navigation item, empties the box.
  await act(() =>
    router.navigate({ to: "/app/$workspaceSlug/contacts", params: { workspaceSlug: "alder" } }),
  );
  expect(box).toHaveValue("");
});
