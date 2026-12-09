import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { Form, FormActions, FormTextField, useForm } from "../index";

const schema = z.object({
  title: z.string().min(1, "Enter a title."),
  notes: z.string().min(1, "Enter notes."),
});

type Values = z.infer<typeof schema>;

const Example = ({
  onSubmit,
  validation = schema,
  syncValues,
  onChange,
  defaults = { title: "", notes: "" },
}: {
  onSubmit: (values: Values) => string | null | Promise<string | null>;
  validation?: typeof schema;
  syncValues?: boolean;
  onChange?: (values: Values) => void;
  defaults?: Values;
}) => {
  const { form, submission } = useForm({
    defaultValues: defaults,
    syncValues,
    onChange,
    schema: validation,
    onSubmit,
    submitErrorMessage: "Could not save. Try again.",
  });

  return (
    <Form
      label="Example"
      submitOnModEnter
      submission={submission}
      actions={
        <FormActions
          submission={submission}
          onCancel={() => {}}
          cancelLabel="Cancel"
          submitLabel="Save"
          submittingLabel="Saving…"
        />
      }
    >
      <form.Field name="title">
        {(field) => <FormTextField field={field} label="Title" />}
      </form.Field>
      <form.Field name="notes">
        {(field) => <FormTextField field={field} label="Notes" multiline />}
      </form.Field>
    </Form>
  );
};

describe("shared forms", () => {
  it("applies shared draft edits to a mounted form without losing focus or echoing a write", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onSubmit = vi.fn(() => null);
    const props = { syncValues: true, onChange, onSubmit };
    const view = render(<Example {...props} defaults={{ title: "First", notes: "" }} />);
    const notes = screen.getByLabelText("Notes");
    await user.type(notes, "Mine");
    onChange.mockClear();
    view.rerender(<Example {...props} defaults={{ title: "Another tab", notes: "Mine" }} />);
    expect(screen.getByLabelText("Title")).toHaveValue("Another tab");
    expect(notes).toHaveFocus();
    expect(notes).toHaveValue("Mine");
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ title: "Another tab", notes: "Mine" });
  });

  it("validates on submit, focuses the first invalid field, and revalidates while correcting it", async () => {
    const user = userEvent.setup();
    const save = vi.fn(() => null);
    render(<Example onSubmit={save} />);
    const title = screen.getByLabelText("Title");
    const notes = screen.getByLabelText("Notes");
    await user.click(title);
    await user.tab();

    expect(screen.queryByText("Enter a title.")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(title).toHaveFocus());
    expect(title).toHaveAccessibleDescription("Enter a title.");
    expect(notes).toHaveAccessibleDescription("Enter notes.");
    expect(save).not.toHaveBeenCalled();

    await user.type(title, "A grant");

    expect(title).not.toHaveAttribute("aria-invalid", "true");

    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(notes).toHaveFocus());

    await user.type(notes, "Ready for review");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(save).toHaveBeenCalledExactlyOnceWith({ title: "A grant", notes: "Ready for review" });
  });

  it("submits with the revision shown when Save was pressed if props change during validation", async () => {
    const save = vi.fn<(_: { revision: number; values: Values }) => null>(() => null);
    const defaults = { title: "A grant", notes: "Ready for review" };

    const editor = (revision: number) => (
      <Example defaults={defaults} onSubmit={(values) => save({ revision, values })} />
    );

    const view = render(editor(3));

    fireEvent.submit(screen.getByRole("form"));
    view.rerender(editor(4));

    await waitFor(() =>
      expect(save).toHaveBeenCalledExactlyOnceWith({ revision: 3, values: defaults }),
    );
  });

  it("blocks repeat submissions and edits while saving, then preserves values for a retry", async () => {
    const user = userEvent.setup();
    let finish!: (error: string | null) => void;
    const save = vi
      .fn<() => string | null | Promise<string | null>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockReturnValue(null);
    const defaults = { title: "A grant", notes: "Keep these notes" };
    render(<Example onSubmit={save} defaults={defaults} />);
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(screen.getByRole("form")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByLabelText("Title")).toBeDisabled();

    fireEvent.submit(screen.getByRole("form"));

    expect(save).toHaveBeenCalledTimes(1);

    await act(async () => finish("The save failed. Try again."));

    expect(screen.getByRole("alert")).toHaveTextContent("The save failed. Try again.");
    expect(screen.getByLabelText("Notes")).toHaveValue(defaults.notes);
    expect(screen.getByLabelText("Title")).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(save).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("The save failed. Try again.")).not.toBeInTheDocument();
  });

  it("reports rejected saves without exposing exception details and permits retry", async () => {
    const user = userEvent.setup();
    const save = vi
      .fn()
      .mockRejectedValueOnce(new Error("private server details"))
      .mockResolvedValue(null);
    render(<Example onSubmit={save} defaults={{ title: "A grant", notes: "Keep this" }} />);
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Could not save. Try again.")).toBeVisible();
    expect(screen.queryByText("private server details")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Notes")).toHaveValue("Keep this");

    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(save).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Could not save. Try again.")).not.toBeInTheDocument();
  });

  it("shows schema errors that apply to the whole form", async () => {
    const user = userEvent.setup();
    const save = vi.fn(() => null);
    render(
      <Example
        onSubmit={save}
        defaults={{ title: "Same", notes: "Same" }}
        validation={schema.refine(
          (value) => value.title !== value.notes,
          "Title and notes must differ.",
        )}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(screen.getByText("Title and notes must differ.")).toBeVisible();
    expect(save).not.toHaveBeenCalled();
  });
});

it("restores lost focus after a failed save so the keyboard can retry", async () => {
  const user = userEvent.setup();

  let finish = (_error: string | null) => {};

  const save = vi
    .fn<() => Promise<string | null>>()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue(null);
  render(<Example onSubmit={save} defaults={{ title: "A grant", notes: "Keep this" }} />);
  const button = screen.getByRole("button", { name: "Save" });
  await user.click(button);
  expect(button).toBeDisabled();
  // Browsers can drop focus when the focused submit control becomes disabled.
  button.blur();

  await act(async () => finish("Try again."));

  await waitFor(() => expect(button).toHaveFocus());
  await user.keyboard("{Control>}{Enter}{/Control}");
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
});

it("keeps a person's new focus when a save fails", async () => {
  const user = userEvent.setup();

  let finish = (_error: string | null) => {};

  const save = () =>
    new Promise<string | null>((resolve) => {
      finish = resolve;
    });

  render(
    <>
      <button>Other work</button>
      <Example onSubmit={save} defaults={{ title: "A grant", notes: "Keep this" }} />
    </>,
  );
  await user.click(screen.getByRole("button", { name: "Save" }));
  const other = screen.getByRole("button", { name: "Other work" });
  await user.click(other);

  await act(async () => finish("Try again."));

  expect(other).toHaveFocus();
});

it("marks the row of form actions apart from the fields", () => {
  render(<Example onSubmit={() => null} />);

  const actions = screen.getByRole("button", { name: "Save" }).closest("[data-form-actions]");
  expect(actions).toContainElement(screen.getByRole("button", { name: "Cancel" }));
  expect(actions).not.toContainElement(screen.getByLabelText("Title"));
});

it("announces draft status in the footer beside Discard, not in the fields", async () => {
  const StatusExample = () => {
    const { form, submission } = useForm({
      defaultValues: { title: "" },
      schema: z.object({ title: z.string() }),
      onSubmit: () => null,
      submitErrorMessage: "Could not save. Try again.",
    });
    return (
      <form.Subscribe selector={(state) => state.isDirty}>
        {(dirty) => (
          <Form
            label="Status example"
            scrollFields
            submission={submission}
            actions={
              <FormActions
                submission={submission}
                status={dirty ? "Draft kept in this tab" : null}
                discard={{ label: "Discard changes", onPress: () => {} }}
                onCancel={() => {}}
                cancelLabel="Close"
                submitLabel="Save"
                submittingLabel="Saving…"
              />
            }
          >
            <form.Field name="title">
              {(field) => <FormTextField field={field} label="Title" />}
            </form.Field>
          </Form>
        )}
      </form.Subscribe>
    );
  };

  const user = userEvent.setup();
  render(<StatusExample />);
  const status = screen.getByRole("status");
  expect(status).toBeEmptyDOMElement();

  await user.type(screen.getByLabelText("Title"), "A grant");

  expect(status).toHaveTextContent("Draft kept in this tab");
  const footer = status.closest("[data-dialog-footer]");
  expect(footer).toContainElement(screen.getByRole("button", { name: "Discard changes" }));
  expect(screen.getByRole("group", { name: "Status example" })).not.toContainElement(status);
});

it("keeps sticky actions, save status, and a save error together in the frame footer", async () => {
  const StickyExample = () => {
    const { form, submission } = useForm({
      defaultValues: { title: "A grant" },
      schema: z.object({ title: z.string() }),
      onSubmit: () => "Could not save. Try again.",
      submitErrorMessage: "Could not save. Try again.",
    });

    return (
      <Form
        label="Sticky example"
        submission={submission}
        stickyActions
        actions={
          <FormActions
            submission={submission}
            status="Draft kept in this tab"
            discard={{ label: "Discard changes", onPress: () => {} }}
            onCancel={() => {}}
            cancelLabel="Close"
            submitLabel="Save"
            submittingLabel="Saving…"
          />
        }
      >
        <form.Field name="title">
          {(field) => <FormTextField field={field} label="Title" />}
        </form.Field>
      </Form>
    );
  };

  const user = userEvent.setup();
  render(<StickyExample />);
  await user.click(screen.getByRole("button", { name: "Save" }));
  const alert = await screen.findByRole("alert");
  const footer = alert.closest("[data-frame-footer]");

  expect(footer).not.toBeNull();
  expect(footer).toHaveAttribute("data-sticky");
  expect(footer).toContainElement(screen.getByRole("status"));
  expect(footer).toContainElement(screen.getByRole("button", { name: "Save" }));
  expect(footer).toContainElement(screen.getByRole("button", { name: "Discard changes" }));
  // The error sits directly above the actions, not in the middle of the fields.
  expect(alert.closest("[data-dialog-feedback]")?.nextElementSibling).toBe(
    screen.getByRole("button", { name: "Save" }).closest("[data-dialog-footer]"),
  );
  expect(screen.getByLabelText("Title").closest("[data-frame-footer]")).toBeNull();
});
