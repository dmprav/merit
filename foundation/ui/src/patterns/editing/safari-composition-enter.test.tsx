import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";

import { MessagesProvider } from "@merit/i18n";

import { DateChoice } from "./date-choice";
import { InlineName } from "./inline-name";

// Safari ends composition before the Enter that confirms it: isComposing is false, keyCode is 229.
// MessageBox already ignores that Enter (message-box.tsx:155-157).
const safariCompositionEnter = { key: "Enter", isComposing: false, keyCode: 229 };

it("keeps the name draft open when Enter confirms a Safari IME composition", async () => {
  const save = vi.fn(async () => null);
  render(
    <InlineName
      value="Community grants"
      label="Rename round"
      errorMessage="Could not save"
      onSave={save}
    />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Community grants" }));
  const input = screen.getByRole("textbox", { name: "Rename round" });
  await user.type(input, " 2027");

  fireEvent.keyDown(input, safariCompositionEnter);

  expect(save).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox", { name: "Rename round" })).toHaveValue(
    "Community grants 2027",
  );
});

it("does not commit a typed date when Enter confirms a Safari IME composition", async () => {
  const choose = vi.fn();
  render(
    <MessagesProvider messages={{}}>
      <DateChoice
        applyLabel="Save date"
        cancelLabel="Cancel"
        onCancel={vi.fn()}
        value="2027-01-21"
        label="Committee date"
        clearLabel="Clear date"
        invalidMessage="Enter a valid date"
        onChoose={choose}
      />
    </MessagesProvider>,
  );
  const user = userEvent.setup();
  const input = screen.getByRole("textbox", { name: "Committee date" });
  await user.clear(input);
  await user.type(input, "2027-02-20");

  fireEvent.keyDown(input, safariCompositionEnter);

  expect(choose).not.toHaveBeenCalled();
});
