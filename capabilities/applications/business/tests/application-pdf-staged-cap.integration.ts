import { randomUUID } from "node:crypto";

import { assert, expect } from "vite-plus/test";

import { pdfLimits } from "@merit/applications/domain";
import { createFundingApplication, registerApplicationPdf } from "@merit/applications/server";
import { actor } from "@merit/organizations/testing/workspace";

import { applicationTest as it } from "./application-test";

const upload = (filename: string) => ({
  filename,
  reference: { objectKey: `files/${randomUUID()}`, byteLength: 18, sha256: "a".repeat(64) },
});

// A manager creating applications in one round sometimes uploads the wrong PDF, removes it
// from the form (the field only drops it locally), and saves with the right one. The
// removed upload stays unattached forever, and no runtime path deletes it.
it("keeps accepting uploads for a manager who replaced a PDF before each save", async ({
  db,
  rounds,
}) => {
  const target = { workspaceSlug: "alder", roundId: rounds.pageInput.publicId };
  for (let index = 0; index <= pdfLimits.stagedPerTarget; index += 1) {
    const wrong = await registerApplicationPdf(db, actor, target, upload(`Wrong ${index}.pdf`));
    expect(wrong.status, `upload ${index} of the wrong file`).toBe("saved");
    const right = await registerApplicationPdf(db, actor, target, upload(`Budget ${index}.pdf`));
    expect(right.status, `upload ${index} of the right file`).toBe("saved");
    assert(right.status === "saved");
    const created = await createFundingApplication(db, actor, {
      workspaceSlug: "alder",
      publicId: target.roundId,
      requestId: randomUUID(),
      title: `Application ${index}`,
      pdfs: [right.pdf],
    });
    expect(created.status).toBe("ok");
  }
});
