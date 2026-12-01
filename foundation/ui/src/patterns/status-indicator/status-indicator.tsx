import { Toggletip } from "../../components/toggletip/toggletip";
import styles from "./status-indicator.module.css";

/**
 * A small icon after a value that offers a brief status qualification, such as an earlier
 * recommendation, on hover, keyboard focus and tap. It is a preset of Toggletip. Place it after the
 * value it qualifies, and keep the status itself visible. Supply a specific `label`, the icon
 * button's accessible name, and a localized `explanation` of one or two sentences; the feature owns
 * its meaning. The explanation appears once, on hover or focus, and stays open when pressed or
 * tapped; Escape and outside press dismiss it. tone="warning", the default and an attention
 * triangle, is for a qualification that needs attention; tone="muted", an info icon, is for neutral
 * supporting context. Substantial evidence belongs in the owning workflow. Keep consequences that
 * change an editing decision visible beside that action instead of hiding them in an indicator. On
 * coarse pointers the trigger widens to the touch target size.
 */
export const StatusIndicator = ({
  label,
  explanation,
  tone = "warning",
}: {
  label: string;
  explanation: string;
  tone?: "warning" | "muted";
}) => (
  <Toggletip label={label} tone={tone === "warning" ? "warning" : "info"}>
    {explanation}
  </Toggletip>
);

/**
 * Reserves an indicator's width where a value has none, so values in a column of figures line up
 * whether or not each one carries an indicator. It widens to the touch target size on coarse
 * pointers, like the indicator.
 */
export const StatusIndicatorSpace = () => <span aria-hidden="true" className={styles.space} />;
