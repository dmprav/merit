import type { AssistantPreview } from "@merit/assistant/tools";

import type { AssistantContext } from "../operations";

export type PreviewContext = AssistantContext & {
  refresh: boolean;
};

type Target = AssistantPreview["targets"][number];

export class PreviewProblem extends Error {
  readonly status: string;
  constructor(status: string) {
    super(status);
    this.status = status;
  }
}

// Rebase only a fresh approval. Evidence-version constraints describe the user's intent.
export const bindRevision = (
  ctx: PreviewContext,
  preview: AssistantPreview,
  key: string,
  expected: number | string | undefined,
  actual: number | string,
) => {
  if (!ctx.refresh && expected !== undefined && expected !== actual) {
    throw new PreviewProblem("conflict");
  }
  preview.input[key] = actual;
};

export const target = (
  kind: string,
  id: string,
  label: string,
  version: string | number,
): Target => ({
  kind,
  id,
  label,
  version: String(version),
});

export const recordValue = <Value>(
  result: { status: "ok"; value: Value } | { status: "not_found" },
) => {
  if (result.status !== "ok") {
    throw new PreviewProblem(result.status);
  }
  return result.value;
};

export const readContact = async (
  { actor, ops, workspaceSlug }: AssistantContext,
  contactId: string,
) => {
  const result = await ops.contacts.getContact(actor, { workspaceSlug, contactId });
  if (result.status !== "ok") {
    throw new PreviewProblem(result.status);
  }
  return result.contact;
};
