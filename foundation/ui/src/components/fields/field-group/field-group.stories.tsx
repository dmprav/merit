import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";

import { Button } from "../../button/button";
import styles from "../field.stories.module.css";
import { TextField } from "../text-field/text-field";
import { FieldGroup } from "./field-group";

const meta = {
  title: "Components/Field group",
  component: FieldGroup,
  decorators: [
    (Story) => (
      <div className={styles.preview}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof FieldGroup>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    legend: "Notes against criteria",
    description: "Optional. Add a note beside any criterion it addresses.",
    children: (
      <>
        <TextField label="Applicant need" multiline rows={3} />
        <TextField label="Delivery plan" multiline rows={3} />
      </>
    ),
  },
  play: async ({ canvas }) => {
    const group = canvas.getByRole("group", { name: "Notes against criteria" });
    await expect(getComputedStyle(group).borderTopWidth).toBe("0px");
    await expect(
      Number(getComputedStyle(canvas.getByText("Notes against criteria")).fontWeight),
    ).toBeGreaterThan(Number(getComputedStyle(canvas.getByText("Applicant need")).fontWeight));
  },
};

export const WithActions: Story = {
  args: {
    legend: "Section 1",
    actions: (
      <Button variant="quiet" aria-label="Section 1 actions">
        Actions
      </Button>
    ),
    children: (
      <>
        <TextField label="Heading or question" />
        <TextField label="Answer" multiline rows={3} />
      </>
    ),
  },
  play: async ({ canvas }) => {
    const group = canvas.getByRole("group", { name: "Section 1" });
    const title = canvas.getByText("Section 1");
    const actions = canvas.getByRole("button", { name: "Section 1 actions" });
    const titleBox = title.getBoundingClientRect();
    const actionsBox = actions.getBoundingClientRect();

    await expect(group.contains(actions)).toBe(true);
    await expect(
      Math.abs(titleBox.top + titleBox.height / 2 - (actionsBox.top + actionsBox.height / 2)),
    ).toBeLessThan(1);
    await expect(actionsBox.bottom).toBeLessThanOrEqual(
      canvas.getByText("Heading or question").getBoundingClientRect().top,
    );
  },
};
