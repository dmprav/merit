import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";

import { ButtonBase } from "../../components/button/button-base";
import { IconBase } from "../../components/icon/icon-base";
import { LoadingIconBase } from "../../components/icon/loading-icon-base";
import { VisuallyHidden } from "../../components/visually-hidden/visually-hidden";
import { isComposing } from "../../foundations/is-composing";
import { useToastWhile } from "../toast/toast";
import styles from "./inline-name.module.css";

type SaveFailure = string | { status: "conflict" } | null;

type InlineNameProps = {
  value: string;
  label: string;
  errorMessage: string;
  onSave: (value: string) => Promise<SaveFailure>;
  /** A revision-guarded rename requires an explicit second gesture once its original save conflicts. */
  conflictRecovery?: { revision: number; label: string; message: string };
  isDisabled?: boolean;
  isPreparing?: boolean;
};

/**
 * A heading-sized editor for renaming a record in place, such as a funding round's title. Use it
 * for a short name; use DateChoice for a calendar date and PropertyButton for other single
 * properties. At rest it is a quiet button showing `value` with a pencil cue; its accessible name
 * is the value and `label` describes the action, such as "Rename round". Editing shows a text field
 * of at most 200 characters that takes exactly the box of the name it replaces, with the same font,
 * line height and text position, so nothing around it moves. A long name wraps in both modes and is
 * never truncated. There are no Save or Cancel buttons: this single-field rename is the one
 * exception to explicit save and close controls. Enter or leaving the field saves; Escape reverts.
 * Enter and Escape keep or return focus to the name, while leaving the field leaves focus where the
 * person put it. An unchanged or empty name reverts without saving. A trailing slot shows the
 * pencil, a spinner while the save is pending (the field stays focused but read-only) or while the
 * editor prepares, and a failure glyph when the save fails. Supply `onSave(value)` returning a
 * promise of null on success or an error message; a thrown error shows `errorMessage`. The error is
 * an alert caption below the field that overlays the content instead of pushing it down; the draft
 * and focus stay for another try. Set isPreparing while a draft is restored, and isDisabled when
 * renaming is unavailable. Place it as a PageHeader `title` so it takes heading size.
 */
export const InlineName = ({
  value,
  label,
  errorMessage,
  conflictRecovery,
  onSave,
  isDisabled = false,
  isPreparing = false,
}: InlineNameProps) => {
  const errorId = useId();
  const {
    editing,
    draft,
    setDraft,
    pending,
    error,
    recovering,
    retry,
    trigger,
    field,
    onKeyDown,
    onBlur,
    open,
  } = useNameEditing({ value, onSave, errorMessage, isPreparing, isDisabled });

  const recovery = recovering ? conflictRecovery : undefined;
  useToastWhile(
    recovery ? { tone: "warning", message: recovery.message } : null,
    recovery?.revision,
  );

  if (!editing) {
    return (
      <ButtonBase
        ref={trigger}
        variant="quiet"
        className={styles.trigger}
        aria-label={value}
        aria-description={label}
        isDisabled={isDisabled}
        onPress={open}
      >
        <span className={styles.text}>{value}</span>
        <span className={styles.slot}>
          <IconBase name="edit" />
        </span>
      </ButtonBase>
    );
  }

  const busy = pending || isPreparing;

  return (
    <span className={styles.editor} data-inline-name-editor>
      {/* Sizes the editor to its text, so the box never changes between reading and editing. */}
      <span className={styles.mirror} aria-hidden="true">
        {draft || value}
      </span>
      <textarea
        ref={field}
        rows={1}
        autoFocus
        aria-label={label}
        value={draft}
        maxLength={200}
        readOnly={busy}
        className={styles.input}
        aria-busy={busy}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        // A name is one line of text that wraps; pasted line breaks become spaces.
        onChange={(event) => setDraft(event.target.value.replace(/\s*[\r\n]+\s*/g, " "))}
        onKeyDown={(event) => onKeyDown(event)}
        onBlur={() => onBlur()}
      />
      <NameSlot busy={busy} failed={Boolean(error)} />
      {recovery && (
        <ButtonBase className={styles.recovery} isDisabled={busy} onPress={retry}>
          {recovery.label}
        </ButtonBase>
      )}
      <NameFeedback preparing={isPreparing} error={error} errorId={errorId} />
    </span>
  );
};

const NameFeedback = ({
  preparing,
  error,
  errorId,
}: {
  preparing: boolean;
  error: string | null;
  errorId: string;
}) => {
  const { t } = useTranslation("common");
  return (
    <>
      {preparing && (
        <span role="status">
          <VisuallyHidden>{t("editorPreparing")}</VisuallyHidden>
        </span>
      )}
      {error && (
        <span role="alert" id={errorId} className={styles.error}>
          {error}
        </span>
      )}
    </>
  );
};

const persistName = async (name: string, save: InlineNameProps["onSave"], errorMessage: string) => {
  try {
    return await save(name);
  } catch {
    return errorMessage;
  }
};

const useNameEditing = ({
  value,
  onSave,
  errorMessage,
  isPreparing,
  isDisabled,
}: Pick<InlineNameProps, "value" | "onSave" | "errorMessage" | "isPreparing" | "isDisabled">) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recovering, setRecovering] = useState(false);
  const saveAtOpen = useRef(onSave);
  // The name when editing opened: an untouched draft reverts even if the record changes meanwhile.
  const openedValue = useRef(value);
  const awaitingPreparation = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const requestTriggerFocus = useTriggerFocus(trigger);
  const saving = useRef(false);

  useLayoutEffect(() => {
    if (editing && !isPreparing && awaitingPreparation.current) {
      setDraft(value);
      saveAtOpen.current = onSave;
      openedValue.current = value;
      awaitingPreparation.current = false;
      if (isDisabled) {
        setEditing(false);
      }
    }
  }, [editing, isPreparing, isDisabled, onSave, value]);

  /** Leaves the editor; focus returns to the name unless the person already moved elsewhere. */
  const close = (restore: boolean) => {
    requestTriggerFocus(restore);
    setEditing(false);
    setRecovering(false);
    setError(null);
  };

  const save = async (restore: boolean) => {
    if (saving.current) {
      return;
    }
    // Nothing can be saved while the editor is still preparing; leaving it just closes.
    if (isPreparing) {
      if (!restore) {
        close(false);
      }
      return;
    }
    const next = draft.trim();
    if (!next || (!recovering && next === openedValue.current)) {
      close(restore);
      return;
    }

    saving.current = true;
    setPending(true);

    const failure = await persistName(next, recovering ? onSave : saveAtOpen.current, errorMessage);
    // Blur can arrive after Enter saves but before React removes the field.
    saving.current = !failure;
    setPending(false);
    if (typeof failure === "object" && failure) {
      setRecovering(true);
    }
    setError(typeof failure === "string" ? failure : null);
    // A failure keeps the editor open with its draft; focus stays wherever the person has it.
    if (!failure) {
      // A save that resolves after the person moved on must not pull focus back.
      const active = document.activeElement;
      const inEditor = field.current?.parentElement?.contains(active);
      close(restore && (!active || active === document.body || Boolean(inEditor)));
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) =>
    handleNameKey(event, {
      revert: () => {
        if (!saving.current) {
          close(true);
        }
      },
      save: () => void save(true),
    });

  const onBlur = () => !recovering && void save(false);

  return {
    editing,
    draft,
    setDraft,
    pending,
    error,
    recovering,
    retry: () => void save(true),
    trigger,
    field,
    onKeyDown,
    onBlur,
    open: () => {
      saving.current = false;
      awaitingPreparation.current = Boolean(isPreparing);
      saveAtOpen.current = onSave;
      openedValue.current = value;
      setDraft(value);
      setEditing(true);
    },
  };
};

/** Returns focus to the name after the editor closes, once the name is back in the page. */
const useTriggerFocus = (trigger: RefObject<HTMLButtonElement | null>) => {
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (restoreFocus.current && trigger.current) {
      restoreFocus.current = false;
      // Only take focus back if nothing else has it, such as a control the save mounted.
      const active = document.activeElement;
      if (!active || active === document.body) {
        trigger.current.focus();
      }
    }
  });
  return (restore: boolean) => {
    restoreFocus.current = restore;
  };
};

const handleNameKey = (
  event: KeyboardEvent<HTMLTextAreaElement>,
  actions: { revert: () => void; save: () => void },
) => {
  if (isComposing(event.nativeEvent)) {
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    actions.revert();
  }
  if (event.key === "Enter") {
    event.preventDefault();
    actions.save();
  }
};

/** The trailing icon slot: the pencil at rest, a spinner while busy, the failure glyph on error. */
const NameSlot = ({ busy, failed }: { busy: boolean; failed: boolean }) => (
  <span className={styles.slot} data-state={slotState(busy, failed)}>
    {busy && <LoadingIconBase />}
    {!busy && <IconBase name={failed ? "failure" : "edit"} />}
  </span>
);

const slotState = (busy: boolean, failed: boolean) => {
  if (busy) {
    return "busy";
  }
  return failed ? "error" : "idle";
};
