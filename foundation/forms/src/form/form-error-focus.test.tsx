import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { Form, FormTextField, useForm } from "../index";

const Example = ({ onSubmit }: { onSubmit: () => null }) => {
  const { form, submission } = useForm({
    defaultValues: { title: "", notes: "" },
    schema: z
      .object({ title: z.string().min(1, "Enter a title."), notes: z.string() })
      .refine((values) => values.notes !== "", { message: "Add notes or a title." }),
    onSubmit,
    submitErrorMessage: "Could not save.",
  });

  return (
    <Form label="Example" submission={submission} actions={<button type="submit">Save</button>}>
      <form.Field name="title">
        {(field) => <FormTextField field={field} label="Title" />}
      </form.Field>
      <form.Field name="notes">
        {(field) => <FormTextField field={field} label="Notes" />}
      </form.Field>
    </Form>
  );
};

it("keeps focus and typing in the field being corrected when a form-wide error clears", async () => {
  const user = userEvent.setup();
  render(<Example onSubmit={vi.fn(() => null)} />);
  const title = screen.getByRole("textbox", { name: "Title" });
  const notes = screen.getByRole("textbox", { name: "Notes" });

  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(title).toHaveFocus());
  expect(screen.getByText("Add notes or a title.")).toBeVisible();

  await user.click(notes);
  await user.keyboard("Budget");

  expect(notes).toHaveFocus();
  expect(notes).toHaveValue("Budget");
  expect(title).toHaveValue("");
});
