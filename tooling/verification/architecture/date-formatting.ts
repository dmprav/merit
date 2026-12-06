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

export const featureViewDateFormatting = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Use the shared locale and timezone formatters in feature views." },
    messages: {
      useSharedFormat:
        "Use Timestamp, CalendarDate, or useFormat for date and time formatting in views.",
    },
  },
  createOnce(context) {
    return {
      CallExpression({ callee }) {
        if (callee.type !== "MemberExpression") {
          return;
        }

        const name = propertyName(callee) ?? undefined;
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
