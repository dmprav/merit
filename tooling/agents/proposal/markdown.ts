import { normalizeRepoPath } from "../../cli.ts";
import type { MatchedMechanism } from "../../verification/architecture/mechanisms.ts";
import type { ProposalInput, ProposalTierClassification, ProposalEvidence } from "./input.ts";

/** A zero-width space splits a quoted comment opener, so only the real marker starts a parse match. */
const neutralizeCommentOpeners = (text: string): string => text.replaceAll("<!--", "<\u200b!--");

const renderBullets = (items: readonly string[]) =>
  items.length > 0
    ? items.map((item) => `- ${neutralizeCommentOpeners(item)}`).join("\n")
    : "- None.";

const renderDetails = (summary: string, body: readonly string[]) => [
  "<details>",
  `<summary>${summary}</summary>`,
  "",
  ...body,
  "</details>",
];

const renderDesignDetails = (
  design: Extract<ProposalInput, { kind: "design" }>["design"],
): string[] =>
  renderDetails("Architecture design & sequencing (not auto-executed)", [
    "**Options:**",
    renderBullets(design.options),
    "",
    `**Recommendation:** ${neutralizeCommentOpeners(design.recommendation)}`,
    "",
    "**PR sequence:**",
    ...design.prSequence.map((step, index) => `${index + 1}. ${neutralizeCommentOpeners(step)}`),
    "",
    "**Open questions:**",
    renderBullets(design.openQuestions),
    "",
  ]);

const renderBriefDetails = (
  brief: Extract<ProposalInput, { kind: "pr" }>["brief"],
  matchedMechanisms: readonly MatchedMechanism[],
): string[] => {
  const mechanisms = matchedMechanisms.map(({ mechanism }) =>
    [
      `\`${mechanism.id}\``,
      `  - Docs: ${mechanism.docs.map((doc) => `\`${doc}\``).join(", ")}`,
      ...(mechanism.invariants ?? []).map((invariant) => `  - ${invariant}`),
    ].join("\n"),
  );

  return renderDetails(
    "Implementer brief (for builder & reviewer)",
    (
      [
        ["Behavior", brief.behavior],
        ["Out of scope", brief.outOfScope],
        ["Precedents", brief.precedents],
        ...(mechanisms.length > 0 ? [["Mechanisms & invariants", mechanisms] as const] : []),
        ...(brief.contracts.length > 0 ? [["Contracts", brief.contracts] as const] : []),
        ["Plan", brief.plan],
        ["Verification", brief.verification],
      ] as const
    ).flatMap(([heading, items]) => [`**${heading}:**`, renderBullets(items), ""]),
  );
};

/** Names where the proposal came from: its scout run, or the issue or pull request it follows up. */
const describeSource = (proposal: Pick<ProposalInput, "run" | "parent">): string =>
  proposal.run !== undefined
    ? `run:${proposal.run}`
    : `parent:${proposal.parent?.type === "pr" ? "PR " : ""}#${proposal.parent?.number}`;

/** Summarizes the proposal's tier, kind, source, depth, size, slices, mechanisms, and protected paths on one line. */
const renderBlastRadius = (
  proposal: ProposalInput,
  classification: ProposalTierClassification,
  depth: number,
  fileCount: number,
): string => {
  const mechanismSummary =
    classification.mechanisms.matched.length > 0
      ? classification.mechanisms.matched.map((entry) => entry.mechanism.id).join(", ")
      : "none";
  const protectedNote =
    classification.protectedPaths.length > 0
      ? ` · protected: ${classification.protectedPaths.join(", ")}`
      : "";
  const kindBadge = proposal.kind === "design" ? " · design" : "";
  return `tier:${classification.tier}${kindBadge} · ${describeSource(proposal)} · depth:${depth} · ~${fileCount} file(s) · slices: ${classification.slices.join(", ")} · mechanisms: ${mechanismSummary}${protectedNote}`;
};

/** A backtick fence longer than any backtick run inside `text`, so evidence cannot close it early. */
const fenceFor = (text: string): string =>
  "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((match) => match[0].length + 1)));

const renderImpact = ({ impact, impactClass }: Pick<ProposalInput, "impact" | "impactClass">) => [
  `**Impact:** ${impactClass}`,
  `- Who: ${neutralizeCommentOpeners(impact.who)}`,
  `- How often: ${neutralizeCommentOpeners(impact.frequency)}`,
  `- Consequence: ${neutralizeCommentOpeners(impact.consequence)}`,
  "",
];

/** What a builder needs to confirm the finding: the command, its output, where, and the test to pick up. */
const renderEvidence = (evidence: ProposalEvidence): string[] => {
  const transcript = `$ ${evidence.command}\n${evidence.output}`;
  const fence = fenceFor(transcript);
  const reproduction =
    evidence.branch && evidence.commit
      ? [
          "",
          `Branch \`${evidence.branch}\`, commit \`${evidence.commit}\`. Pick up the ${evidence.type === "failing-test" ? "failing test" : "evidence commit"}:`,
          "",
          `\`git fetch origin ${evidence.branch} && git cherry-pick ${evidence.commit}\``,
          ...(evidence.type === "failing-test"
            ? [
                "",
                "The commit adds the failing test in a new file, so it cherry-picks cleanly; move it into the owning test file if one exists.",
              ]
            : []),
        ]
      : [];
  return [
    `**Evidence:** ${evidence.type}`,
    "",
    `${fence}text`,
    transcript,
    fence,
    "",
    ...evidence.citations.map((citation) => `- \`${citation}\``),
    ...reproduction,
    "",
  ];
};

export const renderProposalMarkdown = (
  proposal: ProposalInput,
  classification: ProposalTierClassification,
  depth: number,
): string => {
  const normalizedPaths = [...new Set(proposal.paths.map(normalizeRepoPath))];
  const [{ type, branch, commit }] = proposal.evidence; // the marker records the first entry
  const metadata = JSON.stringify({
    kind: proposal.kind,
    ...(proposal.run !== undefined ? { run: proposal.run } : { parent: proposal.parent }),
    depth,
    tier: classification.tier,
    paths: normalizedPaths,
    evidence: { type, ...(branch ? { branch } : {}), ...(commit ? { commit } : {}) },
  })
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e");

  const visible = [
    `**${neutralizeCommentOpeners(proposal.title)}**`,
    `\`${renderBlastRadius(proposal, classification, depth, normalizedPaths.length)}\``,
    "",
    `**Why:** ${neutralizeCommentOpeners(proposal.why)}`,
    "",
    ...renderImpact(proposal),
    ...proposal.evidence.flatMap(renderEvidence),
    "**Change:**",
    ...proposal.change.map((item) => `- ${neutralizeCommentOpeners(item)}`),
    `**Decision / catch:** ${neutralizeCommentOpeners(proposal.decision)}`,
    `**Why NOT:** ${neutralizeCommentOpeners(proposal.whyNot)}`,
    "",
    ...(proposal.kind === "design"
      ? renderDesignDetails(proposal.design)
      : renderBriefDetails(proposal.brief, classification.mechanisms.matched)),
    "",
  ].join("\n");

  return `${visible}\n<!-- merit-proposal: ${metadata} -->\n`;
};
