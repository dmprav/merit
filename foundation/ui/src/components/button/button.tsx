import type { ReactNode } from "react";

import { ButtonBase, type ButtonBaseProps } from "./button-base";

type ButtonProps = Pick<
  ButtonBaseProps,
  | "variant"
  | "size"
  | "iconOnly"
  | "alignment"
  | "ref"
  | "id"
  | "type"
  | "onPress"
  | "isDisabled"
  | "isPending"
  | "autoFocus"
  | "aria-label"
  | "aria-labelledby"
  | "aria-describedby"
  | "aria-expanded"
  | "aria-pressed"
  | "aria-haspopup"
  | "aria-controls"
  | "aria-disabled"
  | "aria-busy"
> & {
  children: ReactNode;
};

/**
 * The command control for actions people take on a page, from routine edits in dense work surfaces
 * to a page's main action. Use Button for commands and Link for destinations. Supply `children`,
 * the label, optionally with an Icon. For an icon-only button set iconOnly and give it an
 * aria-label. The variant carries weight: primary is the filled main action, secondary suits
 * alternatives such as Cancel, quiet is transparent and suits secondary actions, destructive is for
 * removal and revocation, and inline presents a command within copy. Quiet buttons use
 * --button-quiet-background from their surrounding surface for hover and expanded states, and
 * --button-quiet-foreground for their text. Press and keyboard focus retain the shared control
 * treatment, and focus takes precedence over hover. The surrounding layout places a button; Button
 * exposes no class or style escape hatch, so its variant and alignment are the supported
 * presentations. One size serves every product surface; large is only for a prominent entry point
 * on a public page. onPress covers mouse, touch, and keyboard alike. isPending shows a spinner,
 * keeps focus and blocks presses, and with iconOnly the spinner replaces the icon; it suits a
 * command that stays. A command that may leave once its work is recorded, like a decision that
 * folds away, keeps focus with aria-busy and aria-disabled and announces its pending label with a
 * StatusMessage, as a confirmation dialog does. isDisabled removes the button from focus and
 * interaction; do not hang the only explanation of an unavailable action on a disabled button. Pass
 * aria-expanded, aria-pressed, aria-haspopup and aria-controls when the button drives a disclosure,
 * toggle or popup. SectionHeader and PanelSection shift a trailing quiet action in their aside so
 * its text or glyph ends on the content's edge, as alignment="end" does. The minimum height is the
 * small control height.
 */
export const Button = (props: ButtonProps) => <ButtonBase {...props} />;
