import { defineRule, type ESTree } from "vite-plus/lint/plugins";

const elementName = ({ name }: ESTree.JSXOpeningElement) =>
  name.type === "JSXIdentifier" ? name.name : undefined;

/** A string the attribute always holds: `as="section"` or `as={"section"}`. */
const stringValue = (value: ESTree.JSXAttribute["value"] | undefined) => {
  const literal = value?.type === "JSXExpressionContainer" ? value.expression : value;
  return literal?.type === "Literal" && typeof literal.value === "string"
    ? literal.value
    : undefined;
};

const attributeOf = ({ attributes }: ESTree.JSXOpeningElement, attribute: string) =>
  attributes.find(
    (node): node is ESTree.JSXAttribute =>
      node.type === "JSXAttribute" &&
      node.name.type === "JSXIdentifier" &&
      node.name.name === attribute,
  );

/** A `section` element, `Stack as="section"`, or a shared `Section`. */
const isSection = (opening: ESTree.JSXOpeningElement) => {
  const name = elementName(opening);
  return (
    name === "section" ||
    name === "Section" ||
    (name === "Stack" && stringValue(attributeOf(opening, "as")?.value) === "section")
  );
};

type Child = ESTree.JSXElement["children"][number];

/** Children that render something: not whitespace, and not a `{/* comment *\/}`. */
const rendered = (children: readonly Child[]) =>
  children.filter(
    (child) =>
      !(child.type === "JSXText" && child.value.trim() === "") &&
      !(child.type === "JSXExpressionContainer" && child.expression.type === "JSXEmptyExpression"),
  );

type Node = Child | ESTree.Expression | ESTree.JSXEmptyExpression;

/**
 * The elements that may render first for `node`: an element itself, the first child of a
 * fragment, and either branch of `cond && <X />` or `cond ? <X /> : <Y />`.
 */
const leadingElements = (node: Node | undefined): ESTree.JSXElement[] => {
  switch (node?.type) {
    case "JSXElement":
      return [node];
    case "JSXFragment":
      return leadingElements(rendered(node.children)[0]);
    case "JSXExpressionContainer":
      return leadingElements(node.expression);
    case "LogicalExpression":
      return leadingElements(node.right);
    case "ConditionalExpression":
      return [...leadingElements(node.consequent), ...leadingElements(node.alternate)];
    default:
      return [];
  }
};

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
        if (!isSection(node.openingElement)) {
          return;
        }
        for (const first of leadingElements(rendered(node.children)[0])) {
          if (elementName(first.openingElement) === "Divider") {
            context.report({ node: first, messageId: "leadingDivider" });
          }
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
          return;
        }
        // Any element rendered as a heading, such as `VisuallyHidden as="h2"`, sets its own level.
        const as = attributeOf(node, "as");
        const tag = stringValue(as?.value);
        if (as && tag && rawHeading.test(tag)) {
          context.report({ node: as, messageId: "rawHeading", data: { name: tag } });
        }
      },
    };
  },
});
