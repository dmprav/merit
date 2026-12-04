import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vite-plus/test";

import { MessagesProvider } from "@merit/i18n";
import { Toasts } from "@merit/ui/toast";

import { RetainedDraftNotice } from "./retained-draft";

describe("RetainedDraftNotice", () => {
  it("copies retained text to the clipboard and handles copy failures", async () => {
    const user = userEvent.setup();
    const onDiscard = vi.fn();
    let finish!: () => void;
    const writeText = vi
      .fn<Clipboard["writeText"]>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error("Denied"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    render(
      <MessagesProvider messages={{}}>
        <RetainedDraftNotice
          title="Unsaved draft"
          message="Access ended before this draft could save."
          textToCopy="My unsaved reasoning"
          onDiscard={onDiscard}
        >
          <p>My unsaved reasoning</p>
        </RetainedDraftNotice>
        <Toasts />
      </MessagesProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Copy draft" }));
    expect(writeText).toHaveBeenCalledWith("My unsaved reasoning");
    expect(screen.getByRole("button", { name: "Copying…" })).toBeDisabled();
    expect(screen.queryByRole("alertdialog", { name: "Draft copied" })).not.toBeInTheDocument();
    finish();
    expect(await screen.findByRole("alertdialog", { name: "Draft copied" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Copy draft" }));
    expect(await screen.findByRole("alertdialog", { name: "Could not copy draft." })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Discard draft" }));
    expect(onDiscard).toHaveBeenCalledOnce();
  });
});
