import { useTranslation } from "react-i18next";

import { ButtonBase } from "../../components/button/button-base";
import { IconBase } from "../../components/icon/icon-base";
import { LoadingIconBase } from "../../components/icon/loading-icon-base";
import styles from "./editor-loading.module.css";

/**
 * Compact recovery feedback shown inside an editor while its draft is being restored, such as
 * "Preparing editor…" or "Checking for unfinished changes.". Render it inside the editor's existing
 * padded body; it is a status region. Keep the editor's title and Close action available while it
 * shows, so the person can leave and keep reading saved work. Alone in a dialog body it is centered
 * in a stable space; it fades in after a short delay so quick recoveries do not flash. Copy comes
 * from the shared common messages, so render inside Provider.
 */
export const EditorLoading = () => {
  const { t } = useTranslation("common");
  return (
    <span className={styles.loading} role="status" data-body-state>
      <LoadingIconBase className={styles.spinner} />
      <span className={styles.copy}>
        <span className={styles.title}>{t("editorPreparing")}</span>
        <span className={styles.description}>{t("editorPreparingDescription")}</span>
      </span>
    </span>
  );
};

/**
 * Closes an inline editor by pointer or Escape. Supply `label` and `onClose`; set `iconOnly` for a
 * close control whose label becomes its accessible name. It takes focus by default (autoFocus) so
 * Escape works while fields are unavailable; set autoFocus to false when something else should hold
 * focus. Use isDisabled to share the editor's pending guard so a save in progress cannot be hidden.
 * Closing preserves the draft; Discard is a separate action.
 */
export const EditorClose = ({
  label,
  onClose,
  iconOnly = false,
  autoFocus = true,
  isDisabled = false,
}: {
  label: string;
  onClose: () => void;
  iconOnly?: boolean;
  autoFocus?: boolean;
  isDisabled?: boolean;
}) => (
  <ButtonBase
    autoFocus={autoFocus}
    isDisabled={isDisabled}
    variant="quiet"
    iconOnly={iconOnly}
    aria-label={label}
    onPress={onClose}
    onKeyDown={(event) => {
      if (event.key === "Escape" && !isDisabled) {
        event.preventDefault();
        onClose();
      }
    }}
  >
    {iconOnly ? <IconBase name="close" /> : label}
  </ButtonBase>
);
