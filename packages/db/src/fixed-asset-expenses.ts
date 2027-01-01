import {
  EXPENSE_ASSET_REASONS,
  isDepreciableAccount,
  isStraightLineOnly,
  splitTaxInclusive,
  suggestsFixedAsset,
} from "@niho-finance/ledger";
import { appendAuditLog, type Db } from "./audit";
import { postSimpleEntryWithDocument } from "./document-expenses";
import { loadTaxRules, postSimpleEntry } from "./entries";
import { SettingsError } from "./errors";
import { registerFixedAsset } from "./fixed-assets";
import type { ActorOptions } from "./journal";
import { expenseAssetDecisionSchema } from "./schemas/assets";
import { expenseEntrySchema, type SimpleEntryFormInput } from "./schemas/entries";
import { runInTransaction } from "./transaction";

export const ASSET_EXPENSE_KEEP_ACTION = "journal_entry.asset_expense.keep";

/** Keep the expense, or post the asset account and register the acquisition atomically. */
export async function postExpenseWithAssetDecision(
  db: Db,
  input: SimpleEntryFormInput,
  value: unknown,
  options: ActorOptions & { documentId?: string },
) {
  const decision = expenseAssetDecisionSchema.optional().parse(value);
  return runInTransaction(db, async (tx) => {
    const post = (entry: SimpleEntryFormInput) =>
      options.documentId
        ? postSimpleEntryWithDocument(tx, entry, options.documentId, options)
        : postSimpleEntry(tx, entry, options);
    if (!decision) return post(input);
    if (input.type !== "expense")
      throw new SettingsError("支出の記録から固定資産を登録してください");
    const expense = expenseEntrySchema.parse(input);
    if (expense.schedule) throw new SettingsError("固定資産と期間按分は同時に登録できません");
    const account = await tx.account.findUniqueOrThrow({ where: { id: expense.accountId } });
    if (decision.kind === "keep" && isDepreciableAccount(account)) {
      throw new SettingsError("固定資産の科目では償却方法を選んでください");
    }
    const target =
      decision.kind === "keep"
        ? account
        : await tx.account.findUnique({ where: { id: decision.accountId } });
    if (!target?.isActive || (decision.kind !== "keep" && !isDepreciableAccount(target))) {
      throw new SettingsError("有効な固定資産の科目を選んでください");
    }
    const entry = await post({ ...input, type: "expense", accountId: target.id });
    const year = await tx.fiscalYear.findUniqueOrThrow({ where: { id: entry.fiscalYearId } });
    const cost = splitTaxInclusive(expense.amount, expense.taxCategoryCode, expense.entryDate, {
      accountingMethod: year.accountingMethod,
      taxRules: await loadTaxRules(tx),
    }).amount;
    if (!suggestsFixedAsset(account, cost)) {
      throw new SettingsError(
        "経費の科目または金額が変わりました。固定資産の選択を見直してください",
      );
    }
    if (decision.kind === "keep") {
      await appendAuditLog(tx, {
        actor: options.actor,
        action: ASSET_EXPENSE_KEEP_ACTION,
        entity: "journal_entry",
        entityId: entry.id,
        reason:
          decision.reason === "other" ? decision.other : EXPENSE_ASSET_REASONS[decision.reason],
        after: { reason: decision.reason },
      });
      return entry;
    }
    const method =
      decision.kind === "special"
        ? "immediate"
        : decision.kind === "lump"
          ? "lump_sum_3y"
          : isStraightLineOnly({ accountCode: target.code, standardChart: target.standardChart })
            ? "straight_line"
            : "declining_balance";
    await registerFixedAsset(
      tx,
      {
        source: "entry",
        entryId: entry.id,
        accountId: target.id,
        cost: cost.toString(),
        name: decision.name,
        inServiceDate: decision.inServiceDate,
        method,
        usefulLifeYears: decision.kind === "life" ? decision.life : "",
        segmentId: expense.segmentId ?? "",
      },
      options,
    );
    return entry;
  });
}
