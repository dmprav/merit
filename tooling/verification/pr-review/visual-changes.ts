import type {
  PrDiffManifest,
  PrVisualChange,
  PrHeadOnlyManifest,
  PrScreenshotManifest,
} from "../pr-screenshots.ts";
import type { ChangedFile } from "../verification-record.ts";
import { isUiProdPath } from "./diff.ts";
import { formatCappedList, summarizePaths } from "./verification.ts";

const escapeMarkdownAlt = (text: string) =>
  text.replaceAll("[", "(").replaceAll("]", ")").replaceAll("|", "/");

const plural = (count: number, singular: string, pluralForm = `${singular}s`) =>
  count === 1 ? singular : pluralForm;

/** Formats a pixel-diff ratio (0..1) cleanly for a story heading. */
export const formatChangedPercent = (ratio: number): string => {
  const percent = ratio * 100;
  if (percent > 0 && percent < 0.01) {
    return "<0.01%";
  }
  if (percent < 1) {
    return `${percent.toFixed(2)}%`;
  }
  if (percent < 10) {
    return `${percent.toFixed(1)}%`;
  }
  return `${Math.round(percent)}%`;
};

const describeUncomparedDetails = (unchangedCount: number, uncomparableCount: number): string => {
  const parts: string[] = [];
  if (unchangedCount > 0) {
    parts.push(`${unchangedCount} unchanged omitted`);
  }
  if (uncomparableCount > 0) {
    parts.push(`${uncomparableCount} could not be compared`);
  }
  return parts.length > 0 ? ` (${parts.join("; ")})` : "";
};

/** Summarizes how many candidate stories changed visually and reports any incomplete comparisons. */
export const describeVisualChangesSummary = (manifest: PrDiffManifest): string => {
  const stories = plural(manifest.checkedCount, "story", "stories");
  const uncomparable = manifest.uncomparableCount;
  if (manifest.changes.length === 0) {
    if (manifest.checkedCount === 0) {
      if (uncomparable > 0) {
        return `_Could not compare ${uncomparable} candidate ${plural(uncomparable, "story", "stories")} against base._`;
      }
      const files = plural(manifest.affected.storyFiles, "story file");
      return `_No visual changes captured across ${manifest.affected.storyFiles} affected ${files}._`;
    }
    if (uncomparable > 0) {
      return `_Checked ${manifest.checkedCount} candidate ${stories} against base with no visual differences; ${uncomparable} ${plural(uncomparable, "story", "stories")} could not be compared._`;
    }
    return `_Checked ${manifest.checkedCount} candidate ${stories} against base — no visual differences._`;
  }
  const details = describeUncomparedDetails(manifest.unchangedCount, uncomparable);
  if (manifest.changes.length < manifest.totalChanges) {
    return `_Showing ${manifest.changes.length} of ${manifest.totalChanges} visual changes across ${manifest.checkedCount} checked ${stories}${details}, direct files and largest changes first._`;
  }
  const changeWord = plural(manifest.changes.length, "visual change");
  return `_Showing ${manifest.changes.length} ${changeWord} across ${manifest.checkedCount} checked ${stories}${details}._`;
};

/** Labels the collapsed disclosure with exact modified and new story counts. */
export const describeVisualChangesDisclosure = (manifest: PrDiffManifest): string => {
  const modified = manifest.changes.filter((change) => change.kind === "changed").length;
  const added = manifest.changes.filter((change) => change.kind === "new").length;
  const breakdown = modified > 0 && added > 0 ? ` (${modified} modified, ${added} new)` : "";
  if (manifest.changes.length < manifest.totalChanges) {
    return `Show ${manifest.changes.length} of ${manifest.totalChanges} visual changes${breakdown}`;
  }
  if (modified === 0 && added > 0) {
    return `Show ${added} new ${plural(added, "story", "stories")}`;
  }
  if (added === 0) {
    return `Show ${modified} ${plural(modified, "visual change")}`;
  }
  return `Show ${manifest.changes.length} visual changes${breakdown}`;
};

const renderVisualChangeEntry = (change: PrVisualChange): string[] => {
  const label = change.title ? `${change.title} — ${change.name}` : change.storyId;
  const alt = escapeMarkdownAlt(label);
  if (change.kind === "new") {
    return [
      "",
      `**${label}** (\`${change.storyId}\` · new)`,
      "",
      `![After: ${alt}](${change.afterUrl})`,
    ];
  }
  const resized = change.dimensionChanged ? " · resized" : "";
  const meta = `\`${change.storyId}\` · ${formatChangedPercent(change.changedRatio)} changed${resized}`;
  return [
    "",
    `**${label}** (${meta})`,
    "",
    "| Before | After | Diff |",
    "| --- | --- | --- |",
    `| ![Before: ${alt}](${change.beforeUrl}) | ![After: ${alt}](${change.afterUrl}) | ![Diff: ${alt}](${change.diffUrl}) |`,
  ];
};

const renderDiffManifestSection = (manifest: PrDiffManifest): string[] => {
  const lines = ["", "#### Visual Changes", "", describeVisualChangesSummary(manifest)];
  if (manifest.changes.length > 0) {
    lines.push("", "<details>", `<summary>${describeVisualChangesDisclosure(manifest)}</summary>`);
    for (const change of manifest.changes) {
      lines.push(...renderVisualChangeEntry(change));
    }
    lines.push("", "</details>");
  }
  if (manifest.removed.length > 0) {
    lines.push(
      "",
      `- **Removed stories:** ${formatCappedList(manifest.removed.map((story) => story.storyId))}`,
    );
  }
  return lines;
};

const renderHeadOnlyManifestSection = (manifest: PrHeadOnlyManifest): string[] => {
  const reason = manifest.fallbackReason ? ` (${manifest.fallbackReason})` : "";
  const lines = ["", "#### Desktop Screenshots", ""];
  if (manifest.screenshots.length === 0) {
    lines.push(
      `_Base Storybook could not be built for comparison${reason}; no desktop screenshots were captured._`,
    );
    return lines;
  }
  const noun = plural(manifest.screenshots.length, "screenshot");
  lines.push(
    `_Base Storybook could not be built for comparison${reason}; showing ${manifest.screenshots.length} desktop ${noun} from head only._`,
    "",
    "<details>",
    `<summary>Show ${manifest.screenshots.length} desktop ${noun}</summary>`,
  );
  for (const shot of manifest.screenshots) {
    const label = shot.title ? `${shot.title} — ${shot.name}` : shot.storyId;
    lines.push(
      "",
      `**${label}** (\`${shot.storyId}\`)`,
      `![${escapeMarkdownAlt(label)}](${shot.url})`,
    );
  }
  lines.push("", "</details>");
  return lines;
};

const hasVisualManifestContent = (manifest: PrScreenshotManifest | undefined): boolean => {
  if (!manifest) {
    return false;
  }
  if (manifest.mode === "diff") {
    return (
      manifest.checkedCount > 0 ||
      manifest.uncomparableCount > 0 ||
      manifest.changes.length > 0 ||
      manifest.removed.length > 0 ||
      manifest.affected.storyFiles > 0
    );
  }
  return manifest.screenshots.length > 0 || manifest.affected.storyFiles > 0;
};

export const renderUiSection = (
  changedFiles: readonly ChangedFile[],
  manifest?: PrScreenshotManifest,
): string[] => {
  const uiFiles = changedFiles.map((file) => file.path).filter(isUiProdPath);
  const showManifest = hasVisualManifestContent(manifest);
  if (uiFiles.length === 0 && !showManifest) {
    return [];
  }

  const lines: string[] = ["### UI Touched"];
  if (uiFiles.length > 0) {
    lines.push(`- **UI modules:** ${summarizePaths(uiFiles)}`);
  }
  if (showManifest && manifest) {
    lines.push(
      ...(manifest.mode === "diff"
        ? renderDiffManifestSection(manifest)
        : renderHeadOnlyManifestSection(manifest)),
    );
  }
  return lines;
};
