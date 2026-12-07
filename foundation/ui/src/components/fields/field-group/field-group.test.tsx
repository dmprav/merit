import { render, screen } from "@testing-library/react";
import { expect, it } from "vite-plus/test";

import { TextField } from "../text-field/text-field";
import { FieldGroup } from "./field-group";

it("names the group by its legend and describes it without a border", () => {
  render(
    <FieldGroup legend="Notes against criteria" description="Optional, one note per criterion.">
      <TextField label="Need" />
      <TextField label="Fit" />
    </FieldGroup>,
  );
  const group = screen.getByRole("group", { name: "Notes against criteria" });

  expect(group).toHaveAccessibleDescription("Optional, one note per criterion.");
  expect(group.tagName).toBe("FIELDSET");
  expect(screen.getByText("Notes against criteria").tagName).toBe("LEGEND");
  expect(screen.getByRole("textbox", { name: "Need" })).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Fit" })).toBeInTheDocument();
});

it("omits the description relationship when there is no description", () => {
  render(
    <FieldGroup legend="Submitted PDFs">
      <TextField label="Need" />
    </FieldGroup>,
  );

  expect(screen.getByRole("group", { name: "Submitted PDFs" })).not.toHaveAttribute(
    "aria-describedby",
  );
});
