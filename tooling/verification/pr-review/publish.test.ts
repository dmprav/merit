import { describe, expect, test } from "vite-plus/test";

import {
  REVIEW_PACKET_MARKER,
  fitCommentBody,
  upsertReviewPacketComment,
  type ReviewPacketCommentClient,
} from "./publish.ts";

describe("PR review publishing", () => {
  test("trims a packet too long for a comment and closes what it left open", () => {
    const packet = [
      "## Review Packet",
      "- <details><summary>x</summary>",
      "",
      "```sql",
      ...Array.from({ length: 50 }, (_, index) => `line ${index}`),
      "```",
      "</details>",
      "",
    ].join("\n");
    expect(fitCommentBody(packet, 10_000)).toBe(packet);
    const trimmed = fitCommentBody(packet, 260);
    expect(trimmed.length).toBeLessThanOrEqual(260);
    expect(trimmed).toMatch(
      /\n```\n<\/details>\n\n_The packet is \d+ characters, more than a comment holds; the Review Packet job summary has all of it\._\n$/u,
    );

    // A fence opened with four backticks inside a list item closes with the same run and indent.
    const nested = [
      "- <details><summary>x</summary>",
      "",
      "    ````sql",
      "    ```",
      ...Array.from({ length: 50 }, (_, index) => `    line ${index}`),
      "    ````",
      "",
      "    </details>",
    ].join("\n");
    expect(fitCommentBody(nested, 300)).toContain("\n    ````\n</details>\n");

    // A `</details>` inside the SQL does not count as closing the disclosure.
    const quoted = nested.replace("    line 0", "    '</details>'");
    expect(fitCommentBody(quoted, 300)).toContain("\n    ````\n</details>\n");
    // Nor does one in an inline access statement's code span.
    const inline = [
      "- <details><summary>x</summary>",
      "  - `+` `CREATE POLICY p ON t USING (note <> '</details>')`",
      ...Array.from({ length: 50 }, (_, index) => `  - line ${index}`),
      "</details>",
    ].join("\n");
    expect(fitCommentBody(inline, 300)).toMatch(/<\/details>\n\n_/u);

    // Without a job summary that holds it all, the note says the rest is cut instead.
    expect(fitCommentBody(packet, 260, { summaryHasAll: false })).toMatch(
      /so the rest is cut\._\n$/u,
    );
    // A single line longer than the limit is cut at the limit, not kept whole.
    expect(fitCommentBody(`## Review Packet ${"x".repeat(500)}`, 300).length).toBeLessThanOrEqual(
      300,
    );
  });

  test("upserts the sticky PR comment by creating or updating in place", () => {
    const packet = (text: string) => `${REVIEW_PACKET_MARKER}\n${text}`;

    const fakeClient = (
      comments: Array<{ id: number; body: string; authorLogin: string | null }>,
    ) => {
      const calls: string[] = [];
      const client: ReviewPacketCommentClient = {
        listIssueCommentEntries: (number) => {
          calls.push(`list ${number}`);
          return comments;
        },
        postIssueComment: (number, body) => {
          calls.push(`create ${number} ${body}`);
          return 99;
        },
        updateIssueComment: (id, body) => {
          calls.push(`update ${id} ${body}`);
        },
      };
      return { calls, client };
    };

    // Another user quoting the marker must not be patched.
    const quoted = { id: 1, authorLogin: "dmprav", body: `quoted ${REVIEW_PACKET_MARKER}` };
    const otherBot = { id: 5, authorLogin: "github-actions[bot]", body: "other bot comment" };
    const sticky = { id: 77, authorLogin: "github-actions[bot]", body: packet("old packet") };

    const creating = fakeClient([quoted, otherBot]);
    expect(
      upsertReviewPacketComment({ client: creating.client, prNumber: 42, body: packet("hello") }),
    ).toEqual({ action: "created", id: 99 });
    expect(creating.calls).toEqual(["list 42", `create 42 ${packet("hello")}`]);

    const skipping = fakeClient([quoted, otherBot]);
    expect(
      upsertReviewPacketComment({
        client: skipping.client,
        prNumber: 42,
        body: packet("nothing"),
        createIfMissing: false,
      }),
    ).toEqual({ action: "skipped" });
    expect(skipping.calls).toEqual(["list 42"]);

    const updating = fakeClient([quoted, otherBot, sticky]);
    expect(
      upsertReviewPacketComment({
        client: updating.client,
        prNumber: 42,
        body: packet("new packet"),
        // An earlier revision's findings are still replaced when the packet has nothing to say.
        createIfMissing: false,
      }),
    ).toEqual({ action: "updated", id: 77 });
    expect(updating.calls).toEqual(["list 42", `update 77 ${packet("new packet")}`]);
  });
});
