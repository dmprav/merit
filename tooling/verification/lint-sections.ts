import { defineRule, type ESTree } from "vite-plus/lint/plugins";

const elementName = ({ name }: ESTree.JSXOpeningElement) =>
  name.type === "JSXIdentifier" ? name.name : undefined;

const attributeValue = ({ attributes }: ESTree.JSXOpeningElement, attribute: string) => {
  for (const node of attributes) {
    if (
      node.type === "JSXAttribute" &&
      node.name.type === "JSXIdentifier" &&
      node.name.name === attribute
    ) {
      return node.value?.type === "Literal" ? node.value.value : undefined;
    }
  }
  return undefined;
};

/** A `section` element, `Stack as="section"`, or a shared `Section`. */
const isSection = (opening: ESTree.JSXOpeningElement) => {
  const name = elementName(opening);
  return (
    name === "section" ||
    name === "Section" ||
    (name === "Stack" && attributeValue(opening, "as") === "section")
  );
};

const firstChild = (children: ESTree.JSXElement["children"]) =>
  children.find((child) => child.type !== "JSXText" || child.value.trim() !== "");

export const noLeadingSectionDivider = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Keep a divider from opening a section." },
    messages: {
      leadingDivider:
        "Group sibling sections in Sections from @merit/ui/sections, which owns the boundary between them, or move the Divider to where it marks a region.",
    },
  },
  createOnce(context) {
    return {
      JSXElement(node) {
        const first = firstChild(node.children);
        if (
          isSection(node.openingElement) &&
          first?.type === "JSXElement" &&
          elementName(first.openingElement) === "Divider"
        ) {
          context.report({ node: first, messageId: "leadingDivider" });
        }
      },
    };
  },
});

const rawHeading = /^h[2-5]$/;

export const noRawSectionHeading = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Head product sections with the shared heading components." },
    messages: {
      rawHeading:
        "Use SectionHeader, Section, PageHeader or the frame's title instead of a raw <{{ name }}>, so the frame sets its level, size and naming.",
    },
  },
  createOnce(context) {
    return {
      JSXOpeningElement(node) {
        const name = elementName(node);
        if (name && rawHeading.test(name)) {
          context.report({ node, messageId: "rawHeading", data: { name } });
        }
      },
    };
  },
});
