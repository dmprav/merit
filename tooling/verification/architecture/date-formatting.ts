import {
  getTokenAtPosition,
  isElementAccessExpression,
  isPropertyAccessExpression,
} from "typescript/unstable/ast";
import { SymbolFlags, TypeFlags } from "typescript/unstable/sync";
import { defineRule, type ESTree } from "vite-plus/lint/plugins";

import { propertyName } from "../lint-test-calls.ts";
import { projectFor } from "../lint-typescript-project.ts";

const callsDateToLocaleString = (file: string, member: ESTree.MemberExpression) => {
  const project = projectFor(file);
  const source = project?.program.getSourceFile(file);
  if (!project || !source) {
    return false;
  }

  const access = getTokenAtPosition(source, member.property.range[0]).parent;
  if (!isPropertyAccessExpression(access) && !isElementAccessExpression(access)) {
    return false;
  }

  const { checker } = project;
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

        const name = propertyName(callee);
        if (
          name === "toLocaleDateString" ||
          name === "toLocaleTimeString" ||
          (name === "toLocaleString" && callsDateToLocaleString(context.physicalFilename, callee))
        ) {
          context.report({ node: callee.property, messageId: "useSharedFormat" });
        }
      },
    };
  },
});
