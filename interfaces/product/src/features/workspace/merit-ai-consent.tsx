import { useTranslation } from "react-i18next";

import { ConfirmationDialog } from "@merit/ui/confirmation-dialog";

export const MeritAiConsentDialog = ({
  open,
  onOpenChange,
  onAccept,
  pending,
  error,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAccept: () => void;
  pending: boolean;
  error: boolean;
}) => {
  const { t } = useTranslation("web");
  return (
    <ConfirmationDialog
      title={t("aiSettings.consentTitle")}
      description={t("aiSettings.disclosure")}
      cancelLabel={t("aiSettings.cancel")}
      confirmLabel={t("aiSettings.enable")}
      isOpen={open}
      onOpenChange={onOpenChange}
      onConfirm={onAccept}
      isPending={pending}
      error={error ? t("aiSettings.saveError") : null}
    />
  );
};
