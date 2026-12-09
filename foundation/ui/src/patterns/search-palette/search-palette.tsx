import { useState, type ReactNode, type KeyboardEvent } from "react";
import { Autocomplete } from "react-aria-components/Autocomplete";
import { Input, SearchField } from "react-aria-components/SearchField";
import { useTranslation } from "react-i18next";

import { ButtonBase } from "../../components/button/button-base";
import { ModalFrame, type ModalFrameProps } from "../../components/dialog/modal-frame";
import { IconBase } from "../../components/icon/icon-base";
import { isComposing } from "../../foundations/is-composing";
import scrollStyles from "../../foundations/scroll-area.module.css";
import { StatusMessage } from "../status-message/status-message";
import styles from "./search-palette.module.css";
import { type SearchPaletteProps, PaletteBody } from "./search-results";

export {
  type SearchPaletteLinkProps,
  type SearchPaletteItem,
  type SearchPaletteGroup,
} from "./search-results";

/** The keys React Aria's autocomplete forwards to the list to move the highlight. */
const navigationKeys = new Set(["ArrowDown", "ArrowUp", "Home", "End", "PageUp", "PageDown"]);

/**
 * The top match is highlighted as results arrive; the keyboard bar waits for the first key press
 * that moves it, and starts over with each new set of results. Escape dismisses when asked to.
 */
const usePaletteRoot = ({
  resultsId,
  onEscape,
  busy,
}: Pick<SearchPaletteProps, "resultsId" | "onEscape"> & { busy: boolean }) => {
  const [navigated, setNavigated] = useState<{ resultsId: SearchPaletteProps["resultsId"] } | null>(
    null,
  );

  const onKeyDown = (event: KeyboardEvent) => {
    if (navigationKeys.has(event.key)) {
      setNavigated({ resultsId });
    }
    if (event.key !== "Escape") {
      return;
    }
    if (isComposing(event.nativeEvent)) {
      // Keep React Aria's clear and dismiss shortcuts out of the IME's Escape.
      event.stopPropagation();
      return;
    }
    if (onEscape) {
      event.stopPropagation();
      onEscape();
    }
  };

  const hasNavigated = navigated !== null && navigated.resultsId === resultsId;
  return {
    "data-busy": busy || undefined,
    "aria-busy": busy || undefined,
    "data-navigated": hasNavigated || undefined,
    onKeyDownCapture: onKeyDown,
  };
};

/**
 * A search field above links and actions, optionally grouped, for jumping to funding rounds,
 * applications and other workspace records. The field keeps focus. The top match is highlighted
 * when settled results arrive, Up and Down move the highlight through every row across groups, and
 * Enter opens the highlighted row. Navigation rows are real links, so the browser handles modifier
 * and middle clicks. Supply `label`, `resultsLabel`, `value`, `onValueChange`, `groups`,
 * `announcement` and `announcementId`. `announcement` is spoken politely through StatusMessage;
 * change `announcementId` so repeated text counts as new. `busy` keeps previous rows visible but
 * disabled while results are replaced, except items marked availableWhileBusy. `message` replaces
 * the results with guidance, an empty result or a failure; `feedback` shows recovery or truncation
 * alongside usable results; `keyboardHelp` labels the arrow, Enter and Esc hints in the footer.
 * `onOpen` reports a row opened in this tab; `onEscape` dismisses even with text in the field. Host
 * it in SearchPaletteDialog.
 */
export const SearchPalette = ({
  label,
  resultsLabel,
  placeholder,
  keyboardHelp,
  feedback,
  maxLength,
  value,
  onValueChange,
  groups,
  busy = false,
  message,
  announcement,
  announcementId,
  resultsId,
  inputRef,
  onOpen,
  onEscape,
}: SearchPaletteProps) => {
  const rootProps = usePaletteRoot({ resultsId, onEscape, busy });

  return (
    <div className={styles.palette} {...rootProps}>
      <Autocomplete inputValue={value} onInputChange={onValueChange} disableAutoFocusFirst>
        <SearchField aria-label={label} className={styles.field} autoFocus>
          <IconBase name="search" className={styles.icon} />
          <Input
            ref={inputRef}
            className={styles.input}
            placeholder={placeholder}
            maxLength={maxLength}
          />
        </SearchField>
        <div className={styles.progress} aria-hidden="true" />
        <PaletteBody
          message={message}
          label={resultsLabel}
          groups={groups}
          resultsId={resultsId}
          busy={busy}
          onOpen={onOpen}
        />
      </Autocomplete>
      <PaletteFooter feedback={feedback} keyboardHelp={keyboardHelp} />
      <StatusMessage message={announcement} eventId={announcementId} />
    </div>
  );
};

const PaletteFooter = ({
  feedback,
  keyboardHelp,
}: Pick<SearchPaletteProps, "feedback" | "keyboardHelp">) =>
  (feedback || keyboardHelp) && (
    <div className={`${styles.footer} ${scrollStyles.dividerUntilEnd}`}>
      {feedback && <div className={styles.feedback}>{feedback}</div>}
      {keyboardHelp && (
        <div className={styles.hints}>
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> {keyboardHelp.navigate}
          </span>
          <span>
            <kbd>Enter</kbd> {keyboardHelp.open}
          </span>
          <span>
            <kbd>Esc</kbd> {keyboardHelp.close}
          </span>
        </div>
      )}
    </div>
  );

/**
 * A search box near the top of the page with no visible title bar. `title` names the dialog for
 * assistive technology, and a small close control floats over the end of the first row. Outside
 * presses dismiss it unless `isDismissable` is false. On viewports up to 600px wide the box fills
 * the screen. `closeLabel` names the floating close control.
 */
export const SearchPaletteDialog = ({
  title,
  closeLabel,
  isDismissable = true,
  isDismissDisabled,
  children,
  ...props
}: Pick<
  ModalFrameProps,
  "isOpen" | "defaultOpen" | "onOpenChange" | "isDismissable" | "isDismissDisabled" | "trigger"
> & {
  title: string;
  /** Defaults to the shared “Close dialog” message. */
  closeLabel?: string;
  children: ReactNode | ((props: { close: () => void }) => ReactNode);
}) => {
  const { t } = useTranslation("common");

  return (
    <ModalFrame
      {...props}
      isDismissable={isDismissable}
      isDismissDisabled={isDismissDisabled}
      aria-label={title}
      classNames={{ overlay: styles.overlay, modal: styles.modal, dialog: styles.dialog }}
    >
      {(close) => (
        <>
          <ButtonBase
            variant="quiet"
            iconOnly
            aria-label={closeLabel ?? t("closeDialog")}
            isDisabled={isDismissDisabled}
            onPress={close}
            className={styles.close}
          >
            <IconBase name="close" />
          </ButtonBase>
          {typeof children === "function" ? children({ close }) : children}
        </>
      )}
    </ModalFrame>
  );
};
