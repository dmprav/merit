import { screen } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import type { NavigationTarget } from "@merit/grantmaking/api";

import { renderWithRouter } from "../../../tests/render-with-router";
import { NavigationPinsContext, type NavigationPinsState } from "./context";
import { PinButton } from "./pin-button";

const first = { target: { kind: "round", id: "000000000001" }, title: "Community grants" } as const;
const second = { target: { kind: "round", id: "000000000002" }, title: "Another round" } as const;

const state = (change: NavigationPinsState["change"]): NavigationPinsState => ({
  pins: [],
  loading: false,
  unavailable: false,
  busy: false,
  retry: vi.fn(),
  change,
});

// The round and application routes reuse one PinButton instance as the record changes.
const RecordPage = ({ change }: { change: NavigationPinsState["change"] }) => {
  const [record, setRecord] = useState<{ target: NavigationTarget; title: string }>(first);
  return (
    <NavigationPinsContext value={state(change)}>
      <button type="button" onClick={() => setRecord(second)}>
        Open another round
      </button>
      <PinButton target={record.target} title={record.title} />
    </NavigationPinsContext>
  );
};

it("does not carry a failed pin save onto the next record", async () => {
  const { user } = await renderWithRouter(<RecordPage change={async () => false} />);

  await user.click(screen.getByRole("button", { name: "Pin Community grants to sidebar" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Pins could not be saved");

  await user.click(screen.getByRole("button", { name: "Open another round" }));

  expect(screen.getByRole("button", { name: "Pin Another round to sidebar" })).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("does not report a save that fails after the person opened another record", async () => {
  let finish!: (saved: boolean) => void;

  const change = () =>
    new Promise<boolean>((resolve) => {
      finish = resolve;
    });

  const { user } = await renderWithRouter(<RecordPage change={change} />);

  await user.click(screen.getByRole("button", { name: "Pin Community grants to sidebar" }));
  await user.click(screen.getByRole("button", { name: "Open another round" }));
  finish(false);

  expect(await screen.findByRole("button", { name: "Pin Another round to sidebar" })).toBeVisible();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
