import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it } from "vite-plus/test";

import { MoneyField } from "./money-field";

const Example = () => {
  const [value, setValue] = useState("");
  return (
    <>
      <MoneyField
        label="Amount"
        value={value}
        onChange={setValue}
        precisionMessage="Use up to two decimal places."
      />
      <button type="button" onClick={() => setValue("")}>
        Discard
      </button>
    </>
  );
};

it("clears rejection feedback when the value is replaced from outside the field", async () => {
  const user = userEvent.setup();
  render(<Example />);
  const input = screen.getByRole("textbox", { name: "Amount" });
  await user.type(input, "12.345");
  expect(screen.getByRole("status")).toHaveTextContent("Use up to two decimal places.");
  await user.click(screen.getByRole("button", { name: "Discard" }));
  expect(input).toHaveValue("");
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
  expect(input).not.toHaveAccessibleDescription("Use up to two decimal places.");
});
