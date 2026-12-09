import { fireEvent, render as renderBase, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { expect, it, vi } from "vite-plus/test";

import { MessagesProvider } from "@merit/i18n";

import { Button } from "../button/button";
import { DialogContent, ModalDialog, PickerPopover } from "./dialog";

const render = (ui: ReactElement) =>
  renderBase(ui, {
    wrapper: ({ children }) => <MessagesProvider messages={{}}>{children}</MessagesProvider>,
  });

// Safari ends the composition before the Escape that cancels it and reports keyCode 229, as
// foundations/is-composing.ts and the companion panel and search palette already handle (#924).
const safariCancel = { key: "Escape", isComposing: false, keyCode: 229 };

it.each([
  [
    "a modal dialog",
    (onOpenChange: (open: boolean) => void) => (
      <ModalDialog
        title="Record application"
        trigger={<Button>Open</Button>}
        onOpenChange={onOpenChange}
      >
        <DialogContent>
          <input aria-label="Applicant" />
        </DialogContent>
      </ModalDialog>
    ),
  ],
  [
    "a picker popover",
    (onOpenChange: (open: boolean) => void) => (
      <PickerPopover
        title="Choose contact"
        trigger={<Button>Open</Button>}
        onOpenChange={onOpenChange}
      >
        <input aria-label="Applicant" />
      </PickerPopover>
    ),
  ],
])("keeps %s open when Safari's Escape cancels an IME composition", async (_frame, ui) => {
  const user = userEvent.setup();
  const onOpenChange = vi.fn();
  render(ui(onOpenChange));
  await user.click(screen.getByRole("button", { name: "Open" }));
  onOpenChange.mockClear();
  const field = screen.getByRole("textbox", { name: "Applicant" });

  fireEvent.keyDown(field, safariCancel);

  expect(onOpenChange).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog")).toBeInTheDocument();
});
