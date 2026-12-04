import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { TOOLTIP_CLOSE_DELAY, TOOLTIP_OPEN_DELAY } from "../tooltip/tooltip-base";
import { Toggletip } from "./toggletip";

const label = "About this request";
const text = "Requested by Dana Reed.";

const Example = () => (
  <>
    <Toggletip label={label}>{text}</Toggletip>
    <button type="button">Elsewhere</button>
  </>
);

const content = () => screen.queryByRole("group", { name: label });

afterEach(() => vi.useRealTimers());

const timedUser = () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
};

const advance = (milliseconds: number) => {
  act(() => {
    vi.advanceTimersByTime(milliseconds);
  });
};

const hover = async (user: ReturnType<typeof userEvent.setup>) => {
  const trigger = screen.getByRole("button", { name: label });
  fireEvent.pointerMove(trigger);
  await user.hover(trigger);
  return trigger;
};

it("previews its text on hover after the shared delay without becoming a tooltip", async () => {
  const user = timedUser();
  render(<Example />);
  await hover(user);
  expect(content()).not.toBeInTheDocument();
  advance(TOOLTIP_OPEN_DELAY);
  expect(content()).toBeVisible();
  expect(content()).toHaveTextContent(text);
  expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
});

it("describes and controls its open text from the button", async () => {
  const user = userEvent.setup();
  render(<Example />);
  const trigger = screen.getByRole("button", { name: label });
  expect(trigger).not.toHaveAttribute("aria-controls");
  await user.tab();
  const popover = await screen.findByRole("group", { name: label });
  expect(trigger).toHaveAccessibleDescription(text);
  expect(trigger).toHaveAttribute("aria-controls", popover.id);
  expect(screen.getAllByText(text)).toHaveLength(1);
});

it("keeps the text open while the pointer moves onto it and closes it after leaving", async () => {
  const user = timedUser();
  render(<Example />);
  const trigger = await hover(user);
  advance(TOOLTIP_OPEN_DELAY);
  const popover = screen.getByRole("group", { name: label });
  await user.unhover(trigger);
  await user.hover(popover);
  advance(TOOLTIP_CLOSE_DELAY);
  expect(content()).toBeVisible();
  await user.unhover(popover);
  advance(TOOLTIP_CLOSE_DELAY);
  expect(content()).not.toBeInTheDocument();
});

it("stays present while the pointer moves from the text back to the button", async () => {
  const user = timedUser();
  render(<Example />);
  const trigger = await hover(user);
  advance(TOOLTIP_OPEN_DELAY);
  const popover = screen.getByRole("group", { name: label });
  await user.unhover(trigger);
  await user.hover(popover);
  await user.unhover(popover);
  fireEvent.pointerMove(trigger);
  await user.hover(trigger);
  advance(TOOLTIP_CLOSE_DELAY);
  expect(content()).toBe(popover);
  advance(TOOLTIP_OPEN_DELAY);
  expect(content()).toBe(popover);
});

it("previews at once on keyboard focus and closes with Escape", async () => {
  const user = userEvent.setup();
  render(<Example />);
  await user.tab();
  expect(await screen.findByRole("group", { name: label })).toHaveTextContent(text);
  // Cancelled as well as stopped, so a native modal dialog does not also close on this press.
  expect(fireEvent.keyDown(screen.getByRole("button", { name: label }), { key: "Escape" })).toBe(
    false,
  );
  await waitFor(() => expect(content()).not.toBeInTheDocument());
  expect(screen.getByRole("button", { name: label })).toHaveFocus();
});

it("pins on press so the pointer can leave, and a second press closes it", async () => {
  const user = timedUser();
  render(<Example />);
  const trigger = screen.getByRole("button", { name: label });
  await user.click(trigger);
  expect(content()).toBeVisible();
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  await user.unhover(trigger);
  advance(TOOLTIP_CLOSE_DELAY);
  expect(content()).toBeInTheDocument();
  await user.click(trigger);
  expect(content()).not.toBeInTheDocument();
});

it("closes a pinned text with Escape and with a press outside", async () => {
  const user = userEvent.setup();
  render(<Example />);
  const trigger = screen.getByRole("button", { name: label });
  await user.click(trigger);
  await screen.findByRole("group", { name: label });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(content()).not.toBeInTheDocument());
  await user.click(trigger);
  await screen.findByRole("group", { name: label });
  await user.click(screen.getByRole("button", { name: "Elsewhere" }));
  await waitFor(() => expect(content()).not.toBeInTheDocument());
});

it("stays closed after Escape while the pointer is over the text", async () => {
  const user = timedUser();
  render(<Example />);
  await hover(user);
  advance(TOOLTIP_OPEN_DELAY);
  await user.hover(screen.getByRole("group", { name: label }));
  await user.keyboard("{Escape}");
  expect(content()).not.toBeInTheDocument();
  advance(TOOLTIP_OPEN_DELAY);
  expect(content()).not.toBeInTheDocument();
});

it("keeps a pending hover preview dismissed after a quick press and Escape", async () => {
  const user = timedUser();
  render(<Example />);
  const trigger = await hover(user);
  expect(content()).not.toBeInTheDocument();
  await user.click(trigger);
  expect(content()).toBeVisible();
  await user.keyboard("{Escape}");
  expect(content()).not.toBeInTheDocument();
  advance(TOOLTIP_OPEN_DELAY);
  expect(content()).not.toBeInTheDocument();
});

it("closes a pinned text when focus moves into another dialog, leaving that dialog Escape", async () => {
  const dialogEscape = vi.fn();
  document.addEventListener("keydown", dialogEscape);
  const user = userEvent.setup();
  render(
    <>
      <Example />
      <dialog open aria-label="Actions">
        <button type="button">Archive</button>
      </dialog>
    </>,
  );
  await user.click(screen.getByRole("button", { name: label }));
  await screen.findByRole("group", { name: label });

  screen.getByRole("button", { name: "Archive" }).focus();
  await waitFor(() => expect(content()).not.toBeInTheDocument());
  await user.keyboard("{Escape}");
  expect(dialogEscape).toHaveBeenCalledOnce();
  document.removeEventListener("keydown", dialogEscape);
});

it("closes from the popover's dismiss button for screen readers", async () => {
  const user = userEvent.setup();
  render(<Example />);
  await user.click(screen.getByRole("button", { name: label }));
  await screen.findByRole("group", { name: label });

  await user.click(screen.getByRole("button", { name: "Dismiss" }));
  await waitFor(() => expect(content()).not.toBeInTheDocument());
});

it("keeps a pinned text open when the page scrolls", async () => {
  const user = userEvent.setup();
  render(<Example />);
  await user.click(screen.getByRole("button", { name: label }));
  await screen.findByRole("group", { name: label });

  // React Aria closes a non-modal popover synchronously inside the scroll event.
  fireEvent.scroll(document.body);
  expect(content()).toBeInTheDocument();
});

it("draws the icon for its tone", () => {
  render(
    <Toggletip label={label} tone="warning">
      {text}
    </Toggletip>,
  );
  expect(screen.getByRole("button", { name: label }).querySelector("svg")).toHaveClass(
    "lucide-triangle-alert",
  );
});

// Last: after a touch press React Aria ignores the emulated hover that follows it.
it("pins with a touch press", async () => {
  const user = userEvent.setup();
  render(<Example />);
  const trigger = screen.getByRole("button", { name: label });
  await user.pointer([
    { keys: "[TouchA>]", target: trigger },
    { keys: "[/TouchA]", target: trigger },
  ]);
  expect(await screen.findByRole("group", { name: label })).toHaveTextContent(text);
});
