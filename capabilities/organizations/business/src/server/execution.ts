import { permits } from "@merit/access";
import type { Actor } from "@merit/identity";

import type { Result } from "../api/result";
import type { Dependencies } from "./dependencies";
import { fail, OrganizationError } from "./result";

export const organizationResult = async <T>(operation: () => Promise<T>): Promise<Result<T>> => {
  try {
    return { status: "ok", value: await operation() };
  } catch (error) {
    if (error instanceof OrganizationError) {
      return { status: error.problem };
    }
    throw error;
  }
};

export const createExecution = (dependencies: Pick<Dependencies, "isOperator">) => {
  const canAdminister = async (actor: Actor) =>
    permits({ operator: await dependencies.isOperator(actor) }, "administer_organizations");

  const run = <T>(actor: Actor, operator: boolean, operation: () => Promise<T>) =>
    organizationResult(async () => {
      if (operator && !(await canAdminister(actor))) {
        return fail("forbidden");
      }
      return operation();
    });

  return { canAdminister, run };
};
