import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, test } from "vite-plus/test";

import { exportedFiles } from "./bundle";
import { buildCardReadmes, parseCardMeta, type TokenFamilies } from "./cards";
import { buildTokens, parseTokenMeta } from "./tokens";

const root = new URL("../../../", import.meta.url);
const cardsDir = new URL("content/cards/", import.meta.url);
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const noTokens: TokenFamilies = {
  color: { tokens: [] },
  spacing: { tokens: [] },
  radius: { tokens: [] },
  shadow: { tokens: [] },
  size: { tokens: [] },
};

/** Writes source files into a scratch directory and returns the path of each. */
const project = (files: Record<string, string>) => {
  const directory = mkdtempSync(path.join(tmpdir(), "merit-cards-test-"));
  directories.push(directory);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
    writeFileSync(path.join(directory, name), text);
  }
  return (name: string) => path.join(directory, name);
};

const build = (
  meta: Record<string, string[]>,
  files: Record<string, string>,
  { folders = Object.keys(meta), tokens = noTokens, tokensCss = "" } = {},
) => {
  const file = project(files);
  return buildCardReadmes({
    meta: parseCardMeta(meta),
    folders,
    entries: [file("index.tsx")],
    tokens,
    tokensCss,
  });
};

const realTokensCss = () =>
  readFileSync(new URL("foundation/ui/src/foundations/tokens.css", root), "utf8");

const realTokens = () =>
  buildTokens(
    realTokensCss(),
    parseTokenMeta(JSON.parse(readFileSync(new URL("tokens.meta.json", import.meta.url), "utf8"))),
  );

const realReadmes = async () =>
  buildCardReadmes({
    meta: parseCardMeta(
      JSON.parse(readFileSync(new URL("content/cards.json", import.meta.url), "utf8")),
    ),
    folders: readdirSync(cardsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name),
    entries: await exportedFiles(),
    tokens: realTokens(),
    tokensCss: realTokensCss(),
  });

test("documents every card folder from the code, with a doc comment on every export", async () => {
  const readmes = await realReadmes();

  expect(readmes.size).toBe(readdirSync(cardsDir).length);
  for (const text of readmes.values()) {
    expect(text.endsWith("\n")).toBe(true);
  }
});

test("builds identical READMEs from the same commit", async () => {
  expect([...(await realReadmes())]).toEqual([...(await realReadmes())]);
});

test("leaves React Aria props out of a real component and keeps Merit's", async () => {
  const button = (await realReadmes()).get("Button") ?? "";

  expect(button).toContain("- `variant?: ");
  expect(button).not.toContain("`onPress");
  expect(button).toContain("## Tokens");
});

test("reads the Toast card's tokens from its CSS, not from the old hand-written list", async () => {
  const toast = (await realReadmes()).get("Toast") ?? "";

  expect(toast).toContain("`--border-raised`");
  expect(toast).toContain("`--panel-radius`");
  expect(toast).toContain("`--control-radius`"); // its action button renders ButtonBase
});

test("reads tokens through shared foundations and composed modules", async () => {
  const readmes = await realReadmes();

  expect(readmes.get("Select")).toContain("`--popover-radius`");
  expect(readmes.get("SearchPalette")).toContain("`--action-subtle`");
  expect(readmes.get("Link")).toContain("`--on-action`");
});

test("reads tokens through internal modules in other folders, up to other cards' files", async () => {
  const readmes = await realReadmes();

  expect(readmes.get("ConfirmationDialog")).toContain("`--dialog-shadow`");
  expect(readmes.get("PropertyButton")).toContain("`--control-radius`");
});

test("takes defaults from the component a wrapper spreads its props into", async () => {
  expect((await realReadmes()).get("Button")).toContain('(default `"primary"`)');
});

test("lists an icon set's names, drops Storybook links and leaves no empty entry", async () => {
  const readmes = await realReadmes();

  expect(readmes.get("Icon")).toContain("Values: `success`, `attention`");
  expect(readmes.get("ActionMenu")).not.toContain("?path=");
  expect(readmes.get("Brand")).not.toContain("## Exports");
  expect(readmes.get("Toast")).not.toContain("### `Toasts`");
});

test("expands custom properties through aliases to the tokens they reference", async () => {
  const readmes = await realReadmes();

  expect(readmes.get("Button")).toContain("`--control-height-small`");
  expect(readmes.get("MetaItem")).toContain("`--space-2`");
  expect(readmes.get("Attribution")).toContain("`--space-2`");

  const tokens: TokenFamilies = { ...noTokens, spacing: { tokens: [{ name: "space-2" }] } };
  const readme =
    build(
      { Row: ["Row"] },
      {
        "index.tsx": `
          import styles from "./row.module.css";
          /** A row. */
          export const Row = () => styles.row;
        `,
        "row.module.css": ".row { --alias: var(--space-3); gap: var(--alias); }",
      },
      { tokens, tokensCss: ":root { --space-3: var(--space-2); }" },
    ).get("Row") ?? "";

  expect(readme).toContain("- Spacing: `--space-2`");
});

test("reads var() usages through composes, ignoring comments", () => {
  const tokens: TokenFamilies = {
    ...noTokens,
    color: { tokens: [{ name: "surface" }, { name: "action" }, { name: "commented" }] },
  };
  const readme =
    build(
      { Row: ["Row"] },
      {
        "index.tsx": `
          import styles from "./row.module.css";
          /** A row. */
          export const Row = () => styles.row;
        `,
        "row.module.css":
          '.row { composes: base from "./base.module.css"; color: var(--surface); /* var(--commented) */ }',
        "base.module.css": ".base { color: var(--action); }",
      },
      { tokens },
    ).get("Row") ?? "";

  expect(readme).toContain("`--surface`, `--action`");
  expect(readme).not.toContain("commented");
});

test("summarizes a card with its first export, whose entry lists only props, and documents the rest", () => {
  const readmes = build(
    { Panel: ["Panel", "PanelKind"] },
    {
      "index.tsx": `
        /** A bordered region. Group related fields. */
        export const Panel = ({ children }: { children: string }) => children;
        /** The kinds a panel takes. */
        export type PanelKind = "plain" | "raised";
      `,
    },
  );

  expect(readmes.get("Panel")).toBe(`# Panel

A bordered region. Group related fields.

## Exports

### \`Panel\`

Props:

- \`children: string\`

### \`PanelKind\`

The kinds a panel takes.
`);
});

test("lists each prop's type, default and comment, and undocumented props without a description", () => {
  const readme =
    build(
      { Badge: ["Badge"] },
      {
        "index.tsx": `
          import type { AriaProps } from "react-aria-components/Badge";

          type BadgeProps = AriaProps & {
            /** Names the tone. */
            tone?: "neutral" | "danger";
            size?: number;
            label: string;
          };

          /** A status. */
          export const Badge = ({ tone = "neutral", size, label }: BadgeProps) => label + tone + size;
        `,
      },
    ).get("Badge") ?? "";

  expect(readme).toContain(
    '- `tone?: "neutral" | "danger"` (default `"neutral"`) — Names the tone.',
  );
  expect(readme).toContain("- `size?: number`\n");
  expect(readme).toContain("- `label: string`");
  expect(readme).not.toContain("AriaProps");
});

test("follows Pick, Omit, interfaces and imported types, and leaves out what node_modules declares", () => {
  const readme =
    build(
      { Field: ["Field"] },
      {
        "index.tsx": `
          import { type Base, type Shared } from "./base";
          import type { External } from "react-aria-components/Field";

          type Own = Pick<Shared, "id" | "name"> & Omit<Base, "hidden"> & Pick<External, "isDisabled">;

          /** A field. */
          export const Field = (props: Own) => props.id;
        `,
        "base.ts": `
          export interface Shared {
            /** The element id. */
            id: string;
            name: string;
            secret: string;
          }
          interface Root {
            inherited: number;
          }
          export interface Base extends Root {
            hidden: boolean;
            tone: "a" | "b";
          }
        `,
      },
    ).get("Field") ?? "";

  expect(readme).toContain("- `id: string` — The element id.");
  expect(readme).toContain("- `name: string`");
  expect(readme).toContain('- `tone: "a" | "b"`');
  expect(readme).toContain("- `inherited: number`");
  expect(readme).not.toContain("secret");
  expect(readme).not.toContain("hidden");
  expect(readme).not.toContain("isDisabled");
});

test("makes a prop optional when only some union branches declare it", () => {
  const readme =
    build(
      { Alert: ["Alert"] },
      {
        "index.tsx": `
          type AlertProps =
            | { kind: "link"; href: string; label: string }
            | { kind: "button"; label: string; onPress: () => void };

          /** An alert. */
          export const Alert = (props: AlertProps) => props.label;
        `,
      },
    ).get("Alert") ?? "";

  expect(readme).toContain("- `href?: string`");
  expect(readme).toContain("- `onPress?: () => void`");
  expect(readme).toContain("- `label: string`");
});

test("follows Partial, Required and Readonly to the props they wrap", () => {
  const readme =
    build(
      { Form: ["Form"] },
      {
        "index.tsx": `
          type Base = { a: string; b?: number };

          /** A form. */
          export const Form = (
            props: Partial<Pick<Base, "a">> & Required<Pick<Base, "b">> & Readonly<{ c: boolean }>,
          ) => props.a;
        `,
      },
    ).get("Form") ?? "";

  expect(readme).toContain("- `a?: string`");
  expect(readme).toContain("- `b: number`");
  expect(readme).toContain("- `c: boolean`");
});

test("takes defaults from the spread target when the wrapper sets attributes around the spread", () => {
  const readme =
    build(
      { Wrapper: ["Wrapper"] },
      {
        "index.tsx": `
          const Base = ({ tone = "calm" }: { tone?: string }) => tone;

          /** A wrapper. */
          export const Wrapper = (props: { tone?: string }) => <Base id="before" {...props} data-after="x" />;
        `,
      },
    ).get("Wrapper") ?? "";

  expect(readme).toContain('- `tone?: string` (default `"calm"`)');
});

test("follows ComponentProps to the component it names and keeps its defaults", () => {
  const readme =
    build(
      { Adapter: ["Adapter"] },
      {
        "index.tsx": `
          import type { ComponentProps } from "react";

          const Inner = ({ rows = 5, label }: { rows?: number; label: string }) => label + rows;

          /** An adapter. */
          export const Adapter = (props: Omit<ComponentProps<typeof Inner>, "label">) => props.rows;
        `,
      },
    ).get("Adapter") ?? "";

  expect(readme).toContain("- `rows?: number` (default `5`)");
  expect(readme).not.toContain("label");
});

test("keeps list items and paragraphs of a doc comment and joins its wrapped lines", () => {
  const readme =
    build(
      { Stack: ["Stack"] },
      {
        "index.tsx": `
          /**
           * A flow that wraps
           * across lines.
           *
           * - one: first
           *   continued
           * - two: second
           */
          export const Stack = () => null;
        `,
      },
    ).get("Stack") ?? "";

  expect(readme).toContain(
    "A flow that wraps across lines.\n\n- one: first continued\n- two: second",
  );
});

test("joins a wrapped line that starts with a package name", () => {
  const readme =
    build(
      { Field: ["Field"] },
      {
        "index.tsx": `
          /**
           * Use it in forms with
           * @merit/forms for validation.
           */
          export const Field = () => null;
        `,
      },
    ).get("Field") ?? "";

  expect(readme).toContain("Use it in forms with @merit/forms for validation.");
});

test("finds an export through re-exports and its doc comment at the declaration", () => {
  const readme =
    build(
      { Thing: ["Thing", "useThing"] },
      {
        "index.tsx": `
          export { Thing } from "./thing";
          export * from "./hooks";
        `,
        "thing.tsx": `
          import { helper } from "./helper";
          /** A thing. */
          const Thing = () => helper;
          export { Thing };
        `,
        "helper.ts": "export const helper = 1;",
        "hooks.ts": `
          /** Reads the thing. */
          export const useThing = () => 1;
        `,
      },
    ).get("Thing") ?? "";

  expect(readme).toContain("A thing.");
  expect(readme).toContain("Reads the thing.");
});

test("groups the design tokens a component's CSS modules use by family", () => {
  const tokens: TokenFamilies = {
    ...noTokens,
    color: { tokens: [{ name: "surface" }, { name: "border-raised" }, { name: "unused" }] },
    radius: { tokens: [{ name: "panel-radius" }] },
    spacing: { tokens: [{ name: "space-2" }] },
  };
  const readme =
    build(
      { Toast: ["Toast"] },
      {
        "index.tsx": `
          import { Inner } from "./inner";
          /** A toast. */
          export const Toast = () => Inner;
        `,
        "inner.tsx": `
          import styles from "./toast.module.css";
          export const Inner = styles.toast;
        `,
        "toast.module.css": `
          .toast {
            padding: var(--space-2);
            border-radius: var(--panel-radius);
            background: var(--surface);
            border: 1px solid var(--border-raised);
            color: var(--local-only, var(--not-a-token));
          }
        `,
      },
      { tokens },
    ).get("Toast") ?? "";

  expect(readme).toContain(
    "## Tokens\n\n- Colour: `--surface`, `--border-raised`\n- Spacing: `--space-2`\n- Radius: `--panel-radius`\n",
  );
  expect(readme).not.toContain("unused");
  expect(readme).not.toContain("--local-only");
});

test("follows internal modules in other folders but stops at another card's declaring file", () => {
  const tokens: TokenFamilies = {
    ...noTokens,
    color: { tokens: [{ name: "surface" }, { name: "danger" }] },
  };
  const readmes = build(
    { Dialog: ["Dialog"], Button: ["Button"] },
    {
      "index.tsx": `
        export { Dialog } from "./dialog/dialog";
        export { Button } from "./button/button";
      `,
      "dialog/dialog.tsx": `
        import { Frame } from "../frame/frame";
        import { Button } from "../button/button";
        /** A dialog. */
        export const Dialog = () => [Frame, Button];
      `,
      "frame/frame.tsx": `
        import styles from "./frame.module.css";
        export const Frame = styles.frame;
      `,
      "frame/frame.module.css": ".frame { background: var(--surface); }",
      "button/button.tsx": `
        import styles from "./button.module.css";
        /** A button. */
        export const Button = styles.button;
      `,
      "button/button.module.css": ".button { color: var(--danger); }",
    },
    { tokens },
  );

  expect(readmes.get("Dialog")).toContain("- Colour: `--surface`\n");
  expect(readmes.get("Button")).toContain("- Colour: `--danger`\n");
});

test("omits the Tokens section when the component uses none", () => {
  const readme =
    build(
      { Plain: ["Plain"] },
      { "index.tsx": "/** Plain. */\nexport const Plain = () => null;" },
    ).get("Plain") ?? "";

  expect(readme).not.toContain("Tokens");
});

test("rejects an export without a doc comment, naming the card and export", () => {
  expect(() =>
    build(
      { Panel: ["Panel", "Undocumented"] },
      {
        "index.tsx":
          "/** A panel. */\nexport const Panel = () => null;\nexport const Undocumented = 1;",
      },
    ),
  ).toThrow('Card "Panel": export "Undocumented" has no doc comment');
});

test("rejects an export the entry points do not provide, naming the card and export", () => {
  expect(() =>
    build(
      { Panel: ["Panel", "Missing"] },
      {
        "index.tsx": "/** A panel. */\nexport const Panel = () => null;",
      },
    ),
  ).toThrow('Card "Panel": export "Missing" is not exported');
});

test("rejects a card folder without an entry and an entry without a folder", () => {
  const files = { "index.tsx": "/** A panel. */\nexport const Panel = () => null;" };

  expect(() => build({ Panel: ["Panel"] }, files, { folders: ["Panel", "Orphan"] })).toThrow(
    'Card "Orphan" has a folder but no entry',
  );
  expect(() =>
    build({ Panel: ["Panel"], Ghost: ["Panel"] }, files, { folders: ["Panel"] }),
  ).toThrow('cards.json lists card "Ghost", which has no folder');
});

test("reports every problem at once", () => {
  expect(() =>
    build({ A: ["Missing"], B: ["AlsoMissing"] }, { "index.tsx": "export {};" }),
  ).toThrow(/"Missing"[\s\S]*"AlsoMissing"/);
});

test("rejects an entry that lists an export twice or none", () => {
  expect(() => parseCardMeta({ Panel: ["Panel", "Panel"] })).toThrow("lists an export twice");
  expect(() => parseCardMeta({ Panel: [] })).toThrow();
});
