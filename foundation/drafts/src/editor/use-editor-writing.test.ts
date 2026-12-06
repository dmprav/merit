import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import { useEditorWriting } from "../index";

type Failure = { status: string; error?: string } | null;

const setup = (failure: Failure, props: { isOpen?: boolean; ready?: boolean } = {}) => {
  const editor = {
    isOpen: props.isOpen ?? true,
    draft: {},
    isSaving: false,
    canResume: false,
    open: vi.fn(),
    close: vi.fn(async () => undefined),
    save: vi.fn(async (_value: string) => failure),
  };
  const view = renderHook(() =>
    useEditorWriting(editor, { ready: props.ready ?? true, unavailable: null }),
  );
  return { editor, view };
};

it.each([
  [{ status: "invalid", error: "round_ended" }, "validation.roundEnded"],
  [{ status: "invalid", error: "application_withdrawn" }, "editor.withdrawn"],
  [{ status: "invalid", error: "application_not_found" }, "editor.accessLost"],
  [{ status: "not_found" }, "editor.accessLost"],
  [{ status: "signed_out" }, "editor.signedOut"],
])("retains the draft after the denied save %o", async (failure, reason) => {
  const { view } = setup(failure);
  expect(view.result.current.state).toBe("form");

  await act(() => view.result.current.save("value"));

  expect(view.result.current).toMatchObject({ state: "retained", reason });
  expect(
    view.result.current.slots({
      summary: "saved",
      action: "action",
      closeAction: "close",
      renderWriting: () => "writing",
    }).summary,
  ).toBe("saved");
});

it("keeps the form after a recoverable failure and hides the saved record only then", async () => {
  const { view } = setup({ status: "conflict" });

  await act(() => view.result.current.save("value"));

  expect(view.result.current.state).toBe("form");
  const slots = view.result.current.slots({
    summary: "saved",
    action: "action",
    closeAction: "close",
    renderWriting: () => "writing",
  });
  expect(slots).toMatchObject({ summary: null, editor: "writing" });
});

it("forgets a denial when the editor closes", async () => {
  const { view } = setup({ status: "signed_out" });
  await act(() => view.result.current.save("value"));

  await act(() => view.result.current.close());

  expect(view.result.current.state).toBe("form");
});

it.each([
  [{ isOpen: false }, "closed"],
  [{ ready: false }, "loading"],
])("reports the state for %o (%s)", (props, state) => {
  expect(setup(null, props).view.result.current.state).toBe(state);
});
