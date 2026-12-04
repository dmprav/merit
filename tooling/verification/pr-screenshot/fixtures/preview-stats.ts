/** A preview where capability messages flow through the global product message barrel. */
export const previewStats = {
  modules: [
    {
      name: "./../../foundation/ui/src/button/button.tsx",
      reasons: [
        { moduleName: "./../../foundation/ui/src/button/button.stories.tsx" },
        { moduleName: "./../../foundation/ui/src/dialog/dialog.tsx" },
        { moduleName: "./../../capabilities/decisions/web/src/views/decision-editor.tsx" },
      ],
    },
    {
      name: "./../../foundation/ui/src/button/button.module.css?used",
      reasons: [{ moduleName: "./../../foundation/ui/src/button/button.tsx" }],
    },
    {
      name: "./../../foundation/ui/src/dialog/dialog.tsx",
      reasons: [{ moduleName: "./../../foundation/ui/src/dialog/dialog.stories.tsx" }],
    },
    {
      name: "./../../capabilities/decisions/web/src/views/decision-editor.tsx",
      reasons: [
        { moduleName: "./../../capabilities/grantmaking/web/src/views/editor.stories.tsx" },
      ],
    },
    {
      name: "./../../capabilities/reviews/web/src/views/ai-review/messages.en.ts",
      reasons: [{ moduleName: "./../../capabilities/reviews/web/src/messages.tsx" }],
    },
    {
      name: "./../../capabilities/reviews/web/src/messages.tsx",
      reasons: [{ moduleName: "./../../interfaces/product/src/app/messages.tsx" }],
    },
    {
      name: "./../../interfaces/product/src/app/messages.tsx",
      reasons: [
        { moduleName: "./../../capabilities/grantmaking/web/src/views/editor.stories.tsx" },
        { moduleName: "./../../capabilities/grantmaking/web/src/views/history.stories.tsx" },
        { moduleName: "./../../interfaces/product/src/features/reviews/ai-review.stories.tsx" },
      ],
    },
    {
      name: "./../../capabilities/reviews/web/src/views/ai-review/ai-review-content.tsx",
      reasons: [
        { moduleName: "./../../interfaces/product/src/features/reviews/ai-review.stories.tsx" },
      ],
    },
    {
      name: "./../../foundation/ui/src/tokens.css",
      reasons: [{ moduleName: "./.storybook/preview.tsx" }],
    },
    {
      name: "./.storybook/preview.tsx",
      reasons: [{ moduleName: "/virtual:/@storybook/builder-vite/project-annotations.js" }],
    },
    {
      name: "./../../node_modules/.pnpm/react@19/node_modules/react/index.js",
      reasons: [{ moduleName: "./../../foundation/ui/src/button/button.tsx" }],
    },
    ...[
      "foundation/ui/src/button/button.stories.tsx",
      "foundation/ui/src/dialog/dialog.stories.tsx",
      "capabilities/grantmaking/web/src/views/editor.stories.tsx",
      "capabilities/grantmaking/web/src/views/history.stories.tsx",
      "interfaces/product/src/features/reviews/ai-review.stories.tsx",
    ].map((path) => ({
      name: `./../../${path}`,
      reasons: [{ moduleName: "/virtual:/@storybook/builder-vite/storybook-stories.js" }],
    })),
  ],
};
