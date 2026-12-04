import { useTranslation } from "react-i18next";

import {
  commitsFunding,
  previewCommitment,
  type DecisionContent,
  type DecisionOutcome,
  type DecisionVersion,
} from "@merit/decisions/domain";
import type { useForm } from "@merit/forms";
import { useFormat } from "@merit/i18n/format";
import { fromMinorUnits, type Money } from "@merit/money";
import { parseMoneyInput } from "@merit/money/input";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { Stack } from "@merit/ui/layout";
import { Link } from "@merit/ui/link";
import { Text } from "@merit/ui/text";

import type { DecisionDraft, DecisionRound } from "../../contracts/decisions";
import localStyles from "./decision-editor.module.css";

const zero = fromMinorUnits(0n);

const BudgetFigure = ({
  label,
  amount,
  isOver = false,
}: {
  label: string;
  amount: string;
  isOver?: boolean;
}) => (
  <DescriptionList layout="figures">
    <DescriptionListItem label={label}>
      <Text as="strong" variant={isOver ? "attention" : "emphasis"}>
        {amount}
      </Text>
    </DescriptionListItem>
  </DescriptionList>
);

/** The committed and available figures a draft would leave, or the excess it would cause. */
const budgetPreview = (
  round: { budget: Money | null; committed: Money },
  current: DecisionContent | null,
  outcome: DecisionOutcome,
  amount: string,
) => {
  const next = commitsFunding(outcome) ? parseMoneyInput(amount) : zero;
  if (next === null) {
    return { committed: null, available: null, excess: null, noBudget: false };
  }
  const preview = previewCommitment(round, current, { outcome, amount: next });
  if (preview.ok) {
    return { ...preview.totals, excess: null, noBudget: false };
  }
  const committed = "committed" in preview ? preview.committed : null;
  const excess =
    preview.error === "commitment_exceeds_budget" && "excess" in preview ? preview.excess : null;
  return { committed, available: null, excess, noBudget: preview.error === "budget_required" };
};

export const DecisionBudget = ({
  form,
  round,
  versions,
  isBudgetErrorShown,
}: {
  round: DecisionRound;
  versions: readonly DecisionVersion[];
  form: Pick<ReturnType<typeof useForm<DecisionDraft>>["form"], "Subscribe">;
  isBudgetErrorShown: boolean;
}) => {
  const { t } = useTranslation(["committeeDecisions", "common"]);
  const { money } = useFormat();
  const current = versions[0]?.decision ?? null;
  return (
    <div className={localStyles.budgetContext}>
      <Stack gap={2}>
        <BudgetFigure label={t("budget.committedBefore")} amount={money(round.totals.committed)} />
        <BudgetFigure
          label={t("budget.availableBefore")}
          amount={round.totals.available === null ? "—" : money(round.totals.available)}
        />
        {round.totals.withdrawnApplications > 0 && (
          <Text as="p" variant="caption">
            {t("budget.withdrawnNotCounted", { count: round.totals.withdrawnApplications })}
          </Text>
        )}
        <form.Subscribe selector={(state) => [state.values.outcome, state.values.amount] as const}>
          {([outcome, amount]) => {
            const { committed, available, excess, noBudget } = budgetPreview(
              { budget: round.budget, committed: round.totals.committed },
              current,
              outcome,
              amount,
            );

            return (
              <div role="status" aria-label={t("budget.preview")}>
                <Stack gap={2}>
                  <BudgetFigure
                    label={t("budget.committedAfter")}
                    amount={committed === null ? "—" : money(committed)}
                  />
                  {excess ? (
                    <BudgetFigure label={t("budget.over")} amount={money(excess)} isOver />
                  ) : (
                    <BudgetFigure
                      label={t("budget.availableAfter")}
                      amount={available === null ? "—" : money(available)}
                    />
                  )}
                  {noBudget && !isBudgetErrorShown && (
                    <Text as="p" variant="attention">
                      {t("budget.noBudget")}
                    </Text>
                  )}
                </Stack>
              </div>
            );
          }}
        </form.Subscribe>
        <Text as="p" variant="caption">
          <Link href="/docs/decisions#budget" target="_blank" rel="noopener noreferrer">
            {t("budget.guide")}
          </Link>
        </Text>
      </Stack>
    </div>
  );
};
