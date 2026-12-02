import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Notice } from "@merit/ui/notice";

import { AdminDraftProvider, useAdminDrafts } from "./controllers/drafts";

const RecoveryNotice = () => {
  const { t } = useTranslation("administration");
  const { recovery } = useAdminDrafts();
  return (
    recovery && (
      <Notice tone="warning">
        {t(recovery === "conflict" ? "draftRecoveryConflict" : "draftStorageUnavailable")}
      </Notice>
    )
  );
};

export const AdminDrafts = ({ children, scope }: { children: ReactNode; scope?: string }) => (
  <AdminDraftProvider scope={scope}>
    <RecoveryNotice />
    {children}
  </AdminDraftProvider>
);
