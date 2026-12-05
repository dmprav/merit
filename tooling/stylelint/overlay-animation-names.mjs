import selectorParser from "postcss-selector-parser";
import valueParser from "postcss-value-parser";
import stylelint from "stylelint";

const ruleName = "merit/overlay-animation-names";
const messages = stylelint.utils.ruleMessages(ruleName, {
  rejected: (/** @type {string} */ name) =>
    `Use distinct enter and exit keyframes for "${name}" so React Aria can finish closing the overlay`,
});

const globalKeywords = /^(?:none|initial|inherit|unset|revert|revert-layer)$/i;
const shorthandKeywords =
  /^(?:linear|ease(?:-in|-out|-in-out)?|step-start|step-end|infinite|normal|reverse|alternate(?:-reverse)?|forwards|backwards|both|running|paused|auto)$/i;

/** @param {string} property @param {string} value */
const animationNames = (property, value) =>
  valueParser(value).nodes.flatMap((node) => {
    if (node.type === "string") {
      return [node.value];
    }
    if (node.type !== "word" || globalKeywords.test(node.value)) {
      return [];
    }
    const shorthandOption = shorthandKeywords.test(node.value) || valueParser.unit(node.value);
    return property === "animation" && shorthandOption ? [] : [node.value];
  });

/** @param {import("postcss-selector-parser").Attribute} attribute */
const isPositiveState = (attribute) => {
  for (let parent = attribute.parent; parent; parent = parent.parent) {
    if ([":not", ":has"].includes(parent.value?.toLowerCase() ?? "")) {
      return false;
    }
  }
  return true;
};

/** @param {string} selector @param {Set<string>} states */
const collectStates = (selector, states) => {
  selectorParser((root) => {
    root.walkAttributes((attribute) => {
      if (isPositiveState(attribute)) {
        states.add(attribute.attribute);
      }
    });
  }).astSync(selector);
};

/** @type {import("stylelint").Rule} */
const rule = (enabled) => (root, result) => {
  if (!enabled) {
    return;
  }
  /** @type {Set<string>} */
  const entering = new Set();
  /** @type {Map<string, Parameters<typeof stylelint.utils.report>[0]["node"]>} */
  const exiting = new Map();

  root.walkDecls(/^animation(?:-name)?$/i, (declaration) => {
    const states = new Set(/** @type {string[]} */ ([]));
    for (let parent = declaration.parent; parent; parent = parent.parent) {
      if (parent.type === "rule" && parent.selector.includes("[")) {
        collectStates(parent.selector, states);
      }
    }

    for (const name of animationNames(declaration.prop.toLowerCase(), declaration.value)) {
      if (states.has("data-entering")) {
        entering.add(name);
      }
      if (states.has("data-exiting")) {
        exiting.set(name, declaration);
      }
    }
  });

  for (const [name, node] of exiting) {
    if (entering.has(name)) {
      stylelint.utils.report({ result, ruleName, message: messages.rejected(name), node });
    }
  }
};

rule.ruleName = ruleName;
rule.messages = messages;

export default stylelint.createPlugin(ruleName, rule);
