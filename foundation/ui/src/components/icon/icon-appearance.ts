/**
 * How IconBase draws a glyph: its stroke width and whether it is solid. Shared so the design
 * system's exported SVGs follow the same rule as the rendered icon.
 *
 * Solid glyphs mark a state by shape as well as tone: a pinned item, and the square that stops
 * work in progress. Everything else is drawn in outline. Takes a plain name so tooling can call it
 * with names parsed from icon-base.tsx.
 */
export const glyphAppearance = (name: string): { strokeWidth: number; solid: boolean } => ({
  strokeWidth: name === "pinned" ? 1.25 : 1.75,
  solid: name === "pinned" || name === "stop",
});
