import {
  getTokenAtPosition,
  isElementAccessExpression,
  isPropertyAccessExpression,
} from "typescript/unstable/ast";
import { SymbolFlags, TypeFlags } from "typescript/unstable/sync";
import { defineRule, type ESTree } from "vite-plus/lint/plugins";

import { propertyName } from "../lint-test-calls.ts";
import { projectFor } from "../lint-typescript-project.ts";

const isDateSpecificFormatter = (name: string | undefined) =>
  name === "toLocaleDateString" || name === "toLocaleTimeString";

const callsTypedDateFormatter = (
  file: string,
  member: ESTree.MemberExpression,
  name: string | undefined,
) => {
  const project = projectFor(file);
  const source = project?.program.getSourceFile(file);
  if (!project || !source) {
    return false;
  }

  // The closing bracket belongs to the access even when the key is a nested expression.
  const position = member.computed ? member.range[1] - 1 : member.property.range[0];
  const access = getTokenAtPosition(source, position).parent;
  if (!isPropertyAccessExpression(access) && !isElementAccessExpression(access)) {
    return false;
  }

  const { checker } = project;
  const key =
    name === undefined && isElementAccessExpression(access)
      ? checker.getTypeAtLocation(access.argumentExpression)
      : undefined;
  const method = name ?? (key?.isStringLiteralType() ? key.value : undefined);
  if (isDateSpecificFormatter(method)) {
    return true;
  }
  if (method !== "toLocaleString") {
    return false;
  }

  const receiver = checker.getTypeAtLocation(access.expression);
  const date = checker.resolveName("Date", SymbolFlags.Type);
  if (!receiver || !date) {
    return false;
  }

  const dateType = checker.getDeclaredTypeOfSymbol(date);
  const candidates = receiver.isUnionType() ? receiver.getTypes() : [receiver];
  return candidates.some(
    (type) =>
      !(type.flags & (TypeFlags.Any | TypeFlags.Never)) &&
      checker.isTypeAssignableTo(type, dateType),
  );
};

const expressionName = (node: ESTree.Node) => {
  if (node.type === "Identifier") {
    return node.name;
  }
  return node.type === "MemberExpression" ? (propertyName(node) ?? undefined) : undefined;
};

const slicesInstantToUtcDate = (node: ESTree.CallExpression["arguments"][number] | undefined) => {
  if (node?.type !== "CallExpression" || node.callee.type !== "MemberExpression") {
    return false;
  }
  if (
    propertyName(node.callee) !== "slice" ||
    !expressionName(node.callee.object)?.endsWith("At")
  ) {
    return false;
  }

  const [start, end] = node.arguments;
  return (
    start?.type === "Literal" && start.value === 0 && end?.type === "Literal" && end.value === 10
  );
};

export const featureViewDateFormatting = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Use the shared locale and timezone formatters in feature views." },
    messages: {
      formatInstant:
        "Use useFormat().timestamp or Timestamp to format an instant in the viewer's time zone.",
      useSharedFormat:
        "Use Timestamp, CalendarDate, or useFormat for date and time formatting in views.",
    },
  },
  createOnce(context) {
    return {
      CallExpression({ callee, arguments: args }) {
        const name = expressionName(callee);
        if (
          (name === "formatCalendarDate" || name === "calendarDate") &&
          slicesInstantToUtcDate(args[0])
        ) {
          context.report({ node: callee, messageId: "formatInstant" });
        }

        if (callee.type !== "MemberExpression") {
          return;
        }

        const needsTypes = name === "toLocaleString" || (name === undefined && callee.computed);
        if (
          isDateSpecificFormatter(name) ||
          (needsTypes && callsTypedDateFormatter(context.physicalFilename, callee, name))
        ) {
          context.report({ node: callee.property, messageId: "useSharedFormat" });
        }
      },
    };
  },
});
