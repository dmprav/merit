import type { QueryClient, QueryKey } from "@tanstack/react-query";

import { normalizeMoneyInput } from "@merit/money/input";

import type { CreationData, CreationTarget, CreationTransport } from "../../contracts/creation";

type CreationSource = CreationTransport & {
  grantWorkScope: QueryKey;
  open: CreationData["open"];
};

export const createCreationData = (
  client: QueryClient,
  target: CreationTarget,
  source: CreationSource,
): CreationData => ({
  target,
  draftKey:
    target.kind === "round"
      ? `round:${target.workspaceSlug}`
      : target.kind === "workspaceApplication"
        ? `application:${target.workspaceSlug}`
        : `application:${target.workspaceSlug}/${target.roundPublicId}`,
  create: (value, materialLabel) => {
    if (target.kind === "round") {
      return source.createRound({
        workspaceSlug: target.workspaceSlug,
        requestId: value.requestId,
        title: value.title.trim(),
        purpose: value.body.trim(),
        budget: normalizeMoneyInput(value.amount.trim()),
        meetingDate: value.meetingDate || null,
      });
    }
    const publicId = target.kind === "application" ? target.roundPublicId : value.roundId;
    if (!publicId) {
      return Promise.resolve({ status: "invalid", error: "invalid_round" });
    }

    return source.createApplication({
      workspaceSlug: target.workspaceSlug,
      publicId,
      requestId: value.requestId,
      title: value.title.trim(),
      applicant: value.applicant.trim(),
      requested: normalizeMoneyInput(value.amount.trim()),
      ...(value.pdfs?.length ? { pdfs: value.pdfs } : {}),
      answers: value.body.trim()
        ? [
            {
              questionId: value.requestId,
              question: materialLabel,
              response: value.body.trim(),
            },
          ]
        : [],
    });
  },
  refresh: () =>
    client.invalidateQueries({ queryKey: source.grantWorkScope }, { throwOnError: true }),
  open: source.open,
});
