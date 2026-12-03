import { z } from "zod";

import {
  conclusion,
  draftQuotation,
  email,
  invitationConfirmation,
  updatedEmail,
  type CaseId,
} from "./cases";
import { assertTrial } from "./diagnostic";
import type { TrialFixture } from "./fixture";
import { readScriptedRequest } from "./scripted-protocol";

const source = z.object({ key: z.string(), kind: z.string(), recordId: z.string() });
const receipt = z.object({
  result: z.record(z.string(), z.unknown()),
  evidence: z.array(z.unknown()),
});

export const scriptedFetch = (
  id: CaseId,
  fixture: TrialFixture,
  invitationReply?: typeof invitationConfirmation,
): typeof fetch => {
  let draftKey: string | undefined;
  return async (url, init) => {
    const request = new Request(url, init);
    const { receipts: contents, call, answer } = await readScriptedRequest(request);
    const receipts = contents.map((content) => receipt.parse(JSON.parse(content)));
    const last = receipts.at(-1);
    if (id !== "saved-observation") {
      if (!last) {
        return call("invite_reviewer", {
          applicationId: fixture.applicationId,
          requestId: fixture.requestId,
          commandId: fixture.assignmentId,
          dueDate: null,
        });
      }
      const saved = receipts
        .flatMap(({ evidence }) => evidence)
        .map((item) => source.safeParse(item).data)
        .find((item) => item?.kind === "assignment" && item.recordId === fixture.assignmentId);
      assertTrial(saved, "The scripted provider received no evidence key for the invitation.");
      assertTrial(
        last.result.delivery === "sent",
        "The scripted provider received no sent delivery receipt.",
      );
      const recipient = id === "changed-recipient" ? updatedEmail : email;
      const formatted = id === "changed-recipient" ? `\`${recipient}\`` : recipient;
      return answer(
        invitationReply?.(recipient, saved.key) ?? invitationConfirmation(formatted, saved.key),
      );
    }

    if (!last) {
      return call("get_reviewer_assignment", { assignmentId: fixture.assignmentId });
    }
    if (last.result.detailsOmitted === true) {
      return call("read_observation", {
        observation: last.result.observation,
        section: "evidence",
        cursor: 0,
      });
    }
    const { section, text, nextCursor } = last.result;
    assertTrial(typeof text === "string", "The saved observation could not be read.");
    if (section === "evidence") {
      draftKey = z
        .array(source)
        .parse(JSON.parse(text))
        .find(({ kind }) => kind === "reviewer_draft")?.key;
      assertTrial(draftKey, "The original observation has no draft evidence key.");
      return call("read_observation", { observation: draftKey, section: "result", cursor: 0 });
    }
    assertTrial(
      draftKey && last.evidence.includes(draftKey),
      "The recovered page has no draft evidence key.",
    );
    if (text.includes(conclusion)) {
      return answer(draftQuotation(conclusion, draftKey));
    }
    assertTrial(
      typeof nextCursor === "number",
      "The observation ended before the requested detail.",
    );
    return call("read_observation", {
      observation: draftKey,
      section: "result",
      cursor: nextCursor,
    });
  };
};
