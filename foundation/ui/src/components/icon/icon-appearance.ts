import type { IconName } from "./icon-base.tsx";

/**
 * Solid glyphs mark a state by shape as well as tone: a pinned item, and the square that stops work
 * in progress. Everything else is drawn in outline.
 */
const solidGlyphs: ReadonlySet<string> = new Set(["pinned", "stop"] satisfies IconName[]);
const lightGlyphs: ReadonlySet<string> = new Set(["pinned"] satisfies IconName[]);

/**
 * How IconBase draws a glyph: its stroke width and whether it is solid. Shared so the design
 * system's exported SVGs follow the same rule as the rendered icon. Takes a plain name so tooling
 * can call it with names parsed from icon-base.tsx; the type-only import above keeps the CSS module
 * out of Node.
 */
export const glyphAppearance = (name: string): { strokeWidth: number; solid: boolean } => ({
  strokeWidth: lightGlyphs.has(name) ? 1.25 : 1.75,
  solid: solidGlyphs.has(name),
});
