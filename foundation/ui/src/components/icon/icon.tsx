import { IconBase, toneIcons, type IconName } from "./icon-base";

export type { IconName } from "./icon-base";

/** The icon for each tone, so a custom control shows the same glyph a Notice or Badge does. */
export { toneIcons };
import { LoadingIconBase } from "./loading-icon-base";

/**
 * An interface symbol from Merit's named Lucide set, used to reinforce a label. Pass `name`, one of
 * an IconName; IconName lists the valid names. Names say what the glyph draws, never a Merit concept:
 * calendar, document, people and addressBook, not round, application, team or contacts. Its Lucide
 * glyphs share a 16 px size, 1.75 stroke width, normal stroke scaling, and the surrounding text
 * color. The filled pin uses a lighter 1.25 stroke and muted color to keep its saved state quiet,
 * and `stop` is a solid square, so a stop control reads by shape.
 * Extend the explicitly imported set when a new symbol is needed, rather than importing glyphs in
 * features. The control or layout around an icon places it, so never resize or recolor an icon.
 * Icons reinforce labels and are hidden from assistive technology. Give icon-only controls an
 * accessible name from the message catalogs and a target larger than the glyph. Express status
 * meaning in text as well; an icon never carries meaning on its own.
 */
export const Icon = ({ name }: { name: IconName }) => <IconBase name={name} />;

/**
 * The spinner for work in progress. It turns steadily and holds still for people who ask for
 * reduced motion. Like Icon it is hidden from assistive technology, so say what is loading in
 * text; the control around it places it.
 */
export const LoadingIcon = () => <LoadingIconBase />;
