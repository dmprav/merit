import { normalizeRepoPath } from "../../cli.ts";
import type { MatchedMechanism } from "../../verification/architecture/mechanisms.ts";
import type { RepoIdentity } from "../github/transport.ts";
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

const renderDesignDetails = ({
  design,
  change,
}: Extract<ProposalInput, { kind: "design" }>): string[] =>
  renderDetails("Design options and rollout", [
    "**Options:**",
    renderBullets(design.options),
    "",
    "**Proposed scope:**",
    renderBullets(change),
    "",
    "**PR sequence:**",
    ...design.prSequence.map((step, index) => `${index + 1}. ${neutralizeCommentOpeners(step)}`),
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

const renderEvidenceLink = (repo: RepoIdentity, evidence: ProposalEvidence): string[] => {
  const [citation] = evidence.citations;
  if (!citation) {
    return [];
  }
  const separator = citation.lastIndexOf(":");
  const path = citation.slice(0, separator).split("/");
  const lines = citation.slice(separator + 1).replace("-", "-L");
  const ref = evidence.commit ?? "HEAD";
  const urlPath = [repo.owner, repo.name, "blob", ref, ...path].map(encodeURIComponent).join("/");
  return [`[Evidence source](<https://github.com/${urlPath}#L${lines}>)`, ""];
};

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
  repo?: RepoIdentity,
): string => {
  const normalizedPaths = [...new Set(proposal.paths.map(normalizeRepoPath))];
  const [firstEvidence] = proposal.evidence;
  const { type, branch, commit } = firstEvidence; // the marker records the first entry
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

  const maintainerSummary =
    proposal.kind === "design"
      ? [
          "## Decision needed",
          "",
          renderBullets(proposal.design.openQuestions),
          "",
          "## Recommended approach",
          "",
          neutralizeCommentOpeners(proposal.design.recommendation),
        ]
      : [
          ...(proposal.ambiguous
            ? ["## Decision needed", "", neutralizeCommentOpeners(proposal.decision), ""]
            : []),
          "## Proposed change",
          "",
          renderBullets(proposal.change),
        ];

  const body = [
    neutralizeCommentOpeners(proposal.why),
    "",
    ...maintainerSummary,
    "",
    ...(repo ? renderEvidenceLink(repo, firstEvidence) : []),
    ...renderDetails("Evidence and reproduction", proposal.evidence.flatMap(renderEvidence)),
    "",
    ...(proposal.kind === "design"
      ? renderDesignDetails(proposal)
      : renderBriefDetails(proposal.brief, classification.mechanisms.matched)),
    "",
    ...renderDetails("Proposal context", [
      ...renderImpact(proposal),
      ...(proposal.kind === "pr" && proposal.ambiguous
        ? []
        : [`**Decision context:** ${neutralizeCommentOpeners(proposal.decision)}`, ""]),
      `**Trade-off:** ${neutralizeCommentOpeners(proposal.whyNot)}`,
      "",
      `\`${renderBlastRadius(proposal, classification, depth, normalizedPaths.length)}\``,
      "",
    ]),
    "",
  ].join("\n");

  return `${body}\n<!-- merit-proposal: ${metadata} -->\n`;
};
