import type { z } from "zod";

import type { PdfUpload } from "@merit/applications-web/contracts";
import type { createApplicationRequestSchema } from "@merit/applications/api";
import type { ApplicationPdf } from "@merit/applications/domain";
import type { createRoundRequestSchema } from "@merit/rounds/api";

type CreationResult =
  | { status: "ok"; publicId: string }
  | {
      status: "invalid";
      error:
        | "invalid_round"
        | "round_deleted"
        | "invalid_application"
        | "application_deleted"
        | "request_total_too_large";
    }
  | { status: "not_found" | "signed_out" | "unavailable" };

export type CreationDraft = {
  /** The chosen round of a workspace-level application draft; fixed-round targets leave it unset. */
  roundId?: string;
  pdfs?: ApplicationPdf[];
  requestId: string;
  title: string;
  body: string;
  amount: string;
  meetingDate: string;
  applicant: string;
};

export type CreationTarget =
  | { kind: "round"; workspaceSlug: string; workspaceName: string }
  | { kind: "application"; workspaceSlug: string; roundPublicId: string; roundTitle: string }
  | {
      /** An application whose round is chosen in the form, so the draft carries it. */
      kind: "workspaceApplication";
      workspaceSlug: string;
      rounds: readonly CreationRound[];
      /** Pre-selects a round for a draft that starts empty; unset leaves the choice to the person. */
      defaultRoundId: string | null;
    };

export type CreationRound = { id: string; title: string };

export type CreatedRecord = { title: string; publicId: string };

export type CreationData = {
  draftKey: string;
  target: CreationTarget;
  pdfUpload?: PdfUpload;
  /** Staged PDFs are bound to a round, so a workspace-level target builds one per chosen round. */
  pdfUploadForRound?: (roundId: string) => PdfUpload;
  create: (draft: CreationDraft, materialLabel: string) => Promise<CreationResult>;
  refresh: () => Promise<void>;
  open: (record: CreatedRecord) => Promise<void>;
};

export type CreationTransport = {
  createRound: (input: z.infer<typeof createRoundRequestSchema>) => Promise<CreationResult>;
  createApplication: (
    input: z.infer<typeof createApplicationRequestSchema>,
  ) => Promise<CreationResult>;
};
