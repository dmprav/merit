import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { intakeLimits, type ApplicationPdf } from "@merit/applications/domain";

import type { PdfUpload } from "../../../contracts/pdf-upload";
import { Messages } from "../../../messages";
import { SubmittedPdfField } from "./submitted-pdf-field";

const document = (filename: string) => ({ id: crypto.randomUUID(), filename, byteLength: 200 });

const uploadFiles = (source: File[]) => {
  fireEvent.change(screen.getByLabelText("Choose PDFs", { selector: "input" }), {
    target: { files: source },
  });
};

const file = (name: string) => new File(["pdf"], name, { type: "application/pdf" });

const Editor = ({ upload, initial = [] }: { upload: PdfUpload; initial?: ApplicationPdf[] }) => {
  const [value, setValue] = useState(initial);
  return (
    <Messages>
      <SubmittedPdfField
        upload={upload}
        value={value}
        onChange={setValue}
        onPendingChange={() => {}}
      />
    </Messages>
  );
};

it("names the submitted PDFs as a group described by the upload hint", () => {
  render(<Editor upload={{ mode: "files", stage: vi.fn() }} />);

  const group = screen.getByRole("group", { name: "Submitted PDFs" });
  expect(group).toHaveAccessibleDescription(/PDF/);
  expect(within(group).getByRole("button", { name: "Choose PDFs" })).toBeVisible();
});

it("keeps valid PDFs when a selection includes a non-PDF, oversized file and sixth file", async () => {
  const large = file("large.pdf");
  Object.defineProperty(large, "size", { value: intakeLimits.pdfBytes + 1 });
  const stage = vi.fn<PdfUpload["stage"]>(async (source) => ({
    status: "ok",
    pdf: document(source instanceof File ? source.name : source),
  }));
  render(
    <Editor
      upload={{ mode: "files", stage }}
      initial={[1, 2, 3, 4].map((n) => document(`${n}.pdf`))}
    />,
  );
  uploadFiles([file("letter.txt"), large, file("budget.pdf"), file("extra.pdf")]);

  expect(await screen.findByRole("button", { name: "Remove budget.pdf" })).toBeVisible();
  expect(screen.getByText("Up to five static, unencrypted PDFs, 25 MB each.")).toBeVisible();
  for (const n of [1, 2, 3, 4]) {
    expect(screen.getByRole("button", { name: `Remove ${n}.pdf` })).toBeVisible();
  }
  for (const rejected of ["letter.txt", "large.pdf", "extra.pdf"]) {
    expect(screen.queryByRole("button", { name: `Remove ${rejected}` })).not.toBeInTheDocument();
  }
  expect(screen.getByRole("alert")).toHaveTextContent("letter.txt");
  expect(screen.getByRole("alert")).toHaveTextContent("large.pdf exceeds 25 MB");
  expect(screen.getByRole("alert")).toHaveTextContent("up to five PDFs");
  expect(screen.getAllByRole("button", { name: /^Remove /u })).toHaveLength(5);
});

it("retains the old document on a failed replacement and can replace or remove it on retry", async () => {
  const user = userEvent.setup();

  let rejectUpload = () => {};

  const stage = vi
    .fn<PdfUpload["stage"]>()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          rejectUpload = () => resolve({ status: "invalid" });
        }),
    )
    .mockResolvedValueOnce({ status: "ok", pdf: document("revised.pdf") });
  render(<Editor upload={{ mode: "files", stage }} initial={[document("original.pdf")]} />);

  const replace = async (name: string) => {
    await user.click(screen.getByRole("button", { name: "Replace original.pdf" }));
    fireEvent.change(screen.getByLabelText("Replace original.pdf", { selector: "input" }), {
      target: { files: [file(name)] },
    });
  };

  await replace("invalid.pdf");
  const original = screen.getByRole("button", { name: "Replace original.pdf" });
  expect(original).toBeDisabled();
  // Chromium blurs the focused trigger when it becomes disabled. JSDOM keeps it focused.
  original.blur();
  await act(async () => rejectUpload());
  expect(await screen.findByRole("alert")).toHaveTextContent("invalid.pdf");
  expect(original).toHaveFocus();
  await replace("revised.pdf");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Replace revised.pdf" })).toHaveFocus(),
  );
  const remove = screen.getByRole("button", { name: "Remove revised.pdf" });
  expect(screen.queryByText("original.pdf")).not.toBeInTheDocument();
  await user.click(remove);
  expect(screen.queryByText("revised.pdf")).not.toBeInTheDocument();
});

it("keeps one row when a demo sample stages the same file again", async () => {
  const user = userEvent.setup();
  const proposal = document("proposal.pdf");
  const stage = vi.fn<PdfUpload["stage"]>().mockResolvedValue({ status: "ok", pdf: proposal });
  render(<Editor upload={{ mode: "samples", stage }} />);

  const choose = async (name: string) => {
    await user.click(screen.getByRole("button", { name: "Choose a sample PDF" }));
    await user.click(screen.getByRole("menuitem", { name }));
  };

  await choose("Sample proposal");
  expect(await screen.findByRole("button", { name: "Remove proposal.pdf" })).toBeVisible();
  await choose("Sample proposal");
  expect(screen.getAllByRole("button", { name: "Remove proposal.pdf" })).toHaveLength(1);
});

it.each(["before", "after"] as const)(
  "drops the other copy when the file returned by a replacement was %s the original",
  async (duplicatePosition) => {
    const user = userEvent.setup();
    const proposal = document("proposal.pdf");
    const budget = document("budget.pdf");
    const stage = vi.fn<PdfUpload["stage"]>().mockResolvedValue({ status: "ok", pdf: budget });
    const initial = duplicatePosition === "before" ? [budget, proposal] : [proposal, budget];
    render(<Editor upload={{ mode: "samples", stage }} initial={initial} />);

    await user.click(screen.getByRole("button", { name: "Replace proposal.pdf" }));
    await user.click(screen.getByRole("menuitem", { name: "Sample budget" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Replace budget.pdf" })).toHaveFocus(),
    );
    expect(screen.queryByRole("button", { name: "Remove proposal.pdf" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Remove /u })).toHaveLength(1);
  },
);

it("returns focus to the staged replacement unless the user moves it during the upload", async () => {
  const user = userEvent.setup();
  const proposal = document("proposal.pdf");
  const original = document("other.pdf");
  const budget = document("budget.pdf");

  let finishUpload = () => {};

  const stage = vi
    .fn<PdfUpload["stage"]>()
    .mockResolvedValueOnce({ status: "ok", pdf: budget })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishUpload = () => resolve({ status: "ok", pdf: proposal });
        }),
    );
  render(
    <>
      <button>Continue editing</button>
      <Editor upload={{ mode: "samples", stage }} initial={[original, proposal]} />
    </>,
  );

  await user.click(screen.getByRole("button", { name: "Replace proposal.pdf" }));
  await user.click(screen.getByRole("menuitem", { name: "Sample budget" }));
  const replacement = await screen.findByRole("button", { name: "Replace budget.pdf" });
  await waitFor(() => expect(replacement).toHaveFocus());

  await user.keyboard("{Enter}");
  await user.click(screen.getByRole("menuitem", { name: "Sample proposal" }));
  expect(await screen.findByRole("status")).toBeVisible();
  const elsewhere = screen.getByRole("button", { name: "Continue editing" });
  await user.click(elsewhere);
  await act(async () => finishUpload());

  expect(await screen.findByRole("button", { name: "Replace proposal.pdf" })).toBeEnabled();
  expect(elsewhere).toHaveFocus();
});

it("offers only Merit sample choices in a demo", async () => {
  const user = userEvent.setup();
  const stage = vi
    .fn<PdfUpload["stage"]>()
    .mockResolvedValue({ status: "ok", pdf: document("proposal.pdf") });
  render(<Editor upload={{ mode: "samples", stage }} />);

  expect(screen.queryByLabelText("Choose PDFs", { selector: "input" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Choose a sample PDF" }));
  await user.click(screen.getByRole("menuitem", { name: "Sample proposal" }));
  expect(await screen.findByRole("button", { name: "Remove proposal.pdf" })).toBeVisible();
});

it("keeps keyboard focus among the PDF controls after removing a file", async () => {
  const user = userEvent.setup();
  render(
    <Editor
      upload={{ mode: "files", stage: vi.fn() }}
      initial={[document("original.pdf"), document("budget.pdf")]}
    />,
  );
  screen.getByRole("button", { name: "Remove original.pdf" }).focus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("button", { name: "Replace budget.pdf" })).toHaveFocus();
  await user.tab();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("button", { name: "Choose PDFs" })).toHaveFocus();
});
