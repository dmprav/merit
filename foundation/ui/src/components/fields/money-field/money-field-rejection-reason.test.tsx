import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it } from "vite-plus/test";

import { MoneyField } from "./money-field";

const precisionMessage = "Amount unchanged. Use up to two decimal places.";

const Example = () => {
  const [value, setValue] = useState("");
  return (
    <MoneyField
      label="Amount"
      value={value}
      onChange={setValue}
      precisionMessage={precisionMessage}
      prefix={{ text: "€", label: "Euros" }}
    />
  );
};

// The precision message names one cause; input rejected for another reason must not blame decimals.
it.each([
  ["a pasted currency symbol", "€1,000.00"],
  ["a minus sign", "-"],
  ["a letter", "10k"],
])("does not announce the precision message for %s", async (_reason, text) => {
  const user = userEvent.setup();
  render(<Example />);
  const input = screen.getByRole("textbox", { name: "Amount" });

  await user.click(input);
  await user.paste(text);

  expect(screen.getByRole("status")).not.toHaveTextContent(precisionMessage);
});
