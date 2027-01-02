import {
  listEntryTemplates,
  listRules,
  loadEntryFormOptions,
  loadRuleSuggestions,
} from "@niho-finance/db";
import type { Metadata } from "next";
import { PageHeader } from "@/components/ui/page-header";
import { db, loadCompanyFeatures } from "@/lib/data";
import { RulesTable } from "./rules-table";
import { toClientRule } from "./rule-values";

export const metadata: Metadata = { title: "ルール" };

/** 設定 › ルール (15 §10): the rules that fill the chips of /statements or settle lines on import. */
export default async function RulesPage({ searchParams }: PageProps<"/settings/rules">) {
  const prisma = await db();
  const { suggestion: statementId } = await searchParams;
  const [templates, rules, suggestions] = await Promise.all([
    listEntryTemplates(prisma),
    listRules(prisma),
    typeof statementId === "string" && statementId.length > 0 && statementId.length <= 64
      ? loadRuleSuggestions(prisma, { statementId })
      : [],
  ]);
  const [suggestion] = suggestions;
  // The rows the rules refer to stay choosable in their Sheet even when inactive.
  const referenced = rules.flatMap((rule) =>
    [
      rule.walletId,
      rule.action.accountId,
      rule.action.taxCategoryCode,
      rule.action.partnerId,
      rule.action.segmentId,
      rule.action.transferToWalletId,
    ].flatMap((id) => (id ? [id] : [])),
  );
  const options = await loadEntryFormOptions(prisma, { includeIds: referenced });
  const { segments: showSegments } = await loadCompanyFeatures();
  return (
    <>
      <PageHeader title="ルール" back={{ href: "/settings", label: "設定" }} />
      {statementId && !suggestion ? (
        <p role="status" className="mb-2 text-sm text-muted">
          この提案は現在表示できません。
        </p>
      ) : null}
      <RulesTable
        key={suggestion?.statementId ?? "rules"}
        suggestion={suggestion ?? null}
        rules={rules.map(toClientRule)}
        options={{
          entryTemplates: templates.flatMap((row) =>
            row.body ? [{ id: row.id, name: row.name }] : [],
          ),
          accounts: options.accounts,
          taxCategories: options.taxCategories,
          partners: options.partners,
          segments: options.segments,
          wallets: options.wallets,
        }}
        showSegments={showSegments}
      />
    </>
  );
}
