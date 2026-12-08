import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";

import type { ContactsData } from "../contracts";
import { ContactsMessagesProvider } from "../messages";
import { ContactEditor } from "./contact-editor";

it("does not report a retried creation as saved when the server kept the earlier details", async () => {
  // The first create commits but its response is lost; the server answers the retry with the
  // stored record, as contact-changes.integration.ts "returns the current contact when a
  // creation request is retried" requires.
  const stored = {
    id: "new-contact",
    organizationId: "alder",
    publicId: "k7m2p9x4n6rt",
    name: "Sam",
    email: "typo@example.test",
    affiliation: "",
    revision: 0,
    archived: false,
  };
  const save = vi
    .fn<ContactsData["save"]>()
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce({ status: "ok", contact: stored });
  const onSaved = vi.fn();
  render(
    <ContactEditor
      workspaceSlug="alder"
      data={{ contacts: [], readFailed: false, save, refresh: vi.fn(), refreshCurrent: vi.fn() }}
      draftStore={{
        get: vi.fn(),
        has: () => false,
        set: vi.fn(),
        unavailable: false,
        ready: true,
        status: "memory",
      }}
      onSaved={onSaved}
      onClose={vi.fn()}
      onPending={vi.fn()}
    />,
    { wrapper: ContactsMessagesProvider },
  );
  const user = userEvent.setup();
  await user.type(screen.getByRole("textbox", { name: "Name" }), "Sam");
  const email = screen.getByRole("textbox", { name: "Email" });
  await user.type(email, "typo@example.test");
  await user.click(screen.getByRole("button", { name: "Save contact" }));
  expect(await screen.findByText(/Your changes are preserved/)).toBeVisible();

  await user.clear(email);
  await user.type(email, "fixed@example.test");
  await user.click(screen.getByRole("button", { name: "Save contact" }));

  const retried = save.mock.calls[1]?.[0];
  expect(retried).toMatchObject({ action: "create", contactId: save.mock.calls[0]?.[0].contactId });
  expect(retried).toMatchObject({ details: { email: "fixed@example.test" } });
  expect(onSaved).not.toHaveBeenCalledWith(expect.objectContaining({ email: "typo@example.test" }));
});
