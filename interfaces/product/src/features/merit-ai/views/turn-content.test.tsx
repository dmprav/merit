import { render, screen } from "@testing-library/react";
import { expect, it } from "vite-plus/test";

import { RecordValue } from "./record-fields";

it("presents the exact values of nested preview changes as text", () => {
  render(
    <RecordValue
      value={{ oldAmount: "€18,000", newAmount: "€22,000", recipients: ["Maya Thompson"] }}
    />,
  );
  expect(screen.getByText("€18,000")).toBeVisible();
  expect(screen.getByText("€22,000")).toBeVisible();
  expect(screen.getByText("Maya Thompson")).toBeVisible();
});
