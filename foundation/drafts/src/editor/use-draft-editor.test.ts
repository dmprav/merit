import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import { deferred } from "../../tests/deferred";
import { useDraftEditor } from "../index";

type Draft = { text: string };

const initial: Draft = { text: "" };

const setup = (
  overrides: Partial<Parameters<typeof useDraftEditor<Draft, string, never>>[0]> = {},
) => {
  const onDraftChange = vi.fn();
  const onClose = vi.fn();
  const onSave = vi.fn<(value: string) => null>(() => null);
  const view = renderHook(
    (props: { draft?: Draft }) =>
      useDraftEditor<Draft, string, never>({
        initialDraft: initial,
        draft: props.draft,
        onDraftChange,
        onClose,
        onSave,
        ...overrides,
      }),
    { initialProps: {} as { draft?: Draft } },
  );
  return { view, onDraftChange, onClose, onSave };
};

it("seeds the draft once opened, and offers to resume it while closed", () => {
  const { view, onDraftChange } = setup();
  expect(onDraftChange).not.toHaveBeenCalled();

  act(() => view.result.current.open());
  expect(view.result.current.isOpen).toBe(true);
  expect(onDraftChange).toHaveBeenCalledWith(initial, true);

  view.rerender({ draft: { text: "started" } });
  expect(view.result.current.canResume).toBe(false);
});

it("waits for the store before seeding", () => {
  const { view, onDraftChange } = setup({ ready: false });
  act(() => view.result.current.open());
  expect(onDraftChange).not.toHaveBeenCalled();
});

it("drops an untouched draft on close, keeps an edited one, and drops it on discard", async () => {
  const untouched = setup();
  untouched.view.rerender({ draft: initial });
  await act(() => untouched.view.result.current.close());
  expect(untouched.onClose).toHaveBeenCalled();
  expect(untouched.onDraftChange).toHaveBeenCalledWith(undefined, true);
  expect(untouched.view.result.current.canResume).toBe(false);

  const edited = setup();
  edited.view.rerender({ draft: { text: "started" } });
  await act(() => edited.view.result.current.close());
  expect(edited.onDraftChange).not.toHaveBeenCalled();
  expect(edited.view.result.current.canResume).toBe(true);

  await act(() => edited.view.result.current.close(true));
  expect(edited.onDraftChange).toHaveBeenCalledWith(undefined);
});

it("treats the seeded draft as untouched even when initialDraft changed while open", async () => {
  const onDraftChange = vi.fn();
  const seed: Draft = { text: "v1" };
  const view = renderHook(
    (props: { initialDraft: Draft; draft?: Draft }) =>
      useDraftEditor<Draft, string, never>({
        ...props,
        onDraftChange,
        onClose: vi.fn(),
        onSave: () => null,
      }),
    { initialProps: { initialDraft: seed } as { initialDraft: Draft; draft?: Draft } },
  );
  act(() => view.result.current.open());
  expect(onDraftChange).toHaveBeenCalledWith(seed, true);

  view.rerender({ initialDraft: { text: "v2" }, draft: { text: "v1" } });
  await act(() => view.result.current.close());
  expect(onDraftChange).toHaveBeenLastCalledWith(undefined, true);
  expect(view.result.current.canResume).toBe(false);
});

it("drops the seed once its session ends, so later drafts are judged against the live record", async () => {
  const onDraftChange = vi.fn();

  const v = (text: string): Draft => ({ text });

  const view = renderHook(
    (props: { initialDraft: Draft; draft?: Draft }) =>
      useDraftEditor<Draft, string, never>({
        ...props,
        onDraftChange,
        onClose: vi.fn(),
        onSave: () => null,
      }),
    { initialProps: { initialDraft: v("v1") } as { initialDraft: Draft; draft?: Draft } },
  );

  // Open on v1, type, and close: the draft is kept.
  act(() => view.result.current.open());
  view.rerender({ initialDraft: v("v1"), draft: v("v1") });
  view.rerender({ initialDraft: v("v1"), draft: v("typed") });
  await act(() => view.result.current.close());
  expect(onDraftChange).not.toHaveBeenCalledWith(undefined, true);

  // The record changes to v2; reopening and reverting to v1 still differs from the record.
  view.rerender({ initialDraft: v("v2"), draft: v("typed") });
  act(() => view.result.current.open());
  view.rerender({ initialDraft: v("v2"), draft: v("v1") });
  await act(() => view.result.current.close());
  expect(onDraftChange).not.toHaveBeenCalledWith(undefined, true);
  expect(view.result.current.canResume).toBe(true);

  // A new untouched session ends with its seed cleared, so a peer draft equal to it resumes.
  view.rerender({ initialDraft: v("v2") });
  act(() => view.result.current.open());
  view.rerender({ initialDraft: v("v2"), draft: v("v2") });
  await act(() => view.result.current.close());
  expect(onDraftChange).toHaveBeenLastCalledWith(undefined, true);
  view.rerender({ initialDraft: v("v3") });
  view.rerender({ initialDraft: v("v3"), draft: v("v2") });
  expect(view.result.current.canResume).toBe(true);
});

it("keeps a draft returned to the seed while closing, since the seed ended on divergence", async () => {
  let finishClose!: () => void;
  const onDraftChange = vi.fn();

  const v = (text: string): Draft => ({ text });

  const view = renderHook(
    (props: { initialDraft: Draft; draft?: Draft }) =>
      useDraftEditor<Draft, string, never>({
        ...props,
        onDraftChange,
        onClose: () => new Promise<void>((resolve) => (finishClose = resolve)),
        onSave: () => null,
      }),
    { initialProps: { initialDraft: v("v1") } as { initialDraft: Draft; draft?: Draft } },
  );
  act(() => view.result.current.open());
  view.rerender({ initialDraft: v("v2"), draft: v("v1") });

  let closing!: Promise<void>;
  act(() => {
    closing = view.result.current.close();
  });
  // A peer edits the draft and returns it to the seed while onClose is pending.
  view.rerender({ initialDraft: v("v2"), draft: v("peer") });
  view.rerender({ initialDraft: v("v2"), draft: v("v1") });
  await act(async () => {
    finishClose();
    await closing;
  });

  expect(onDraftChange).not.toHaveBeenCalledWith(undefined, true);
});

it("does not clear writing entered after the editor reopened while closing", async () => {
  let finishClose!: () => void;

  const onClose = () => new Promise<void>((resolve) => (finishClose = resolve));

  const { view, onDraftChange } = setup({ onClose });
  view.rerender({ draft: { text: "saved" } });

  let closing!: Promise<void>;
  act(() => {
    closing = view.result.current.close(true);
  });
  act(() => view.result.current.open());
  view.rerender({ draft: { text: "new writing" } });
  onDraftChange.mockClear();
  await act(async () => {
    finishClose();
    await closing;
  });

  expect(onDraftChange).not.toHaveBeenCalledWith(undefined);
});

it("reports a save that throws as unavailable and a refusal as is", async () => {
  const { view, onSave } = setup();
  onSave.mockImplementationOnce(() => {
    throw new Error("offline");
  });
  let failure: unknown;
  await act(async () => {
    failure = await view.result.current.save("one");
  });
  expect(failure).toEqual({ status: "unavailable" });
  expect(view.result.current.isSaving).toBe(false);

  await act(async () => {
    failure = await view.result.current.save("two");
  });
  expect(failure).toBeNull();
});

it("closes an open editor when its shared draft is cleared elsewhere", () => {
  const { view, onClose, onDraftChange } = setup();
  view.rerender({ draft: { text: "edited in both tabs" } });
  act(() => view.result.current.open());
  view.rerender({});
  expect(view.result.current.isOpen).toBe(false);
  expect(onClose).toHaveBeenCalledOnce();
  expect(onDraftChange).not.toHaveBeenCalled();
});

it("retains the submitted writing when a peer clears it during a failed save", async () => {
  const { promise, reject } = deferred<null>();
  const draft = { text: "Submitted writing" };
  const { view, onClose, onDraftChange } = setup({ onSave: () => promise });
  view.rerender({ draft });
  act(() => view.result.current.open());
  let pending!: Promise<unknown>;
  act(() => {
    pending = view.result.current.save(draft.text);
  });
  view.rerender({});
  expect(view.result.current.isOpen).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
  expect(view.result.current.draft).toEqual(draft);

  await act(async () => {
    reject(new Error("offline"));
    expect(await pending).toEqual({ status: "unavailable" });
    view.rerender({ draft });
  });
  expect(onDraftChange).toHaveBeenCalledWith(draft);
  expect(view.result.current.isOpen).toBe(true);
});
