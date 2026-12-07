import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";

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
