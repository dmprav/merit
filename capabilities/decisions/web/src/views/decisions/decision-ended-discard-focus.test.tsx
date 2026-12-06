import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import type { DecisionDraft } from "../../contracts/decisions";
import { decisionApplication, decisionRound, oneVersion } from "../../testing/fixtures";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { DecisionEditor } from "./decision-editor";

const retained: DecisionDraft = {
  outcome: "Fund",
  amount: "24000.00",
  conditions: "",
  reason: "Unsaved reason written before the round ended.",
  decidedBy: "Funding committee",
  decisionDate: "2026-01-18",
  changeExplanation: "Draft explanation.",
};

const EndedRound = () => {
  const [draft, setDraft] = useState<DecisionDraft | undefined>(retained);
  return (
    <DecisionEditor
      application={decisionApplication}
      round={{ ...decisionRound, endedAt: "2026-02-01T00:00:00.000Z" }}
      versions={oneVersion}
      draft={draft}
      onDraftChange={setDraft}
      onSave={vi.fn()}
    />
  );
};

it("keeps keyboard focus on the page after discarding a draft retained by an ended round", async () => {
  const user = userEvent.setup();
  render(<EndedRound />, { wrapper: GrantmakingMessagesProvider });

  await user.click(screen.getByRole("button", { name: /Recover decision draft for/ }));
  await user.click(screen.getByRole("button", { name: "Discard draft" }));

  expect(screen.queryByRole("button", { name: "Copy draft" })).not.toBeInTheDocument();
  // The edit action that the editor restores focus to is now disabled.
  expect(screen.getByRole("button", { name: /Change decision for/ })).toBeDisabled();
  // Discarding removes the notice and disables the recover action, so focus must land on
  // something that remains (as intake #751 and preparation #767 do), not fall back to <body>.
  await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(document.activeElement).not.toBe(document.body);
});
