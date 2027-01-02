import { listEntryTemplates } from "./entry-templates";
import { toSuggestRule } from "./rule-json";
import type { Db } from "./audit";
import type { SuggestRule } from "@niho-finance/ledger";
/** The active rules with valid JSON (broken rows are left out: they never match). */
export async function loadActiveRules(db: Db): Promise<SuggestRule[]> {
  const rows = await db.rule.findMany({
    where: { isActive: true },
    orderBy: [{ priority: "desc" }, { id: "asc" }],
  });
  const rules = rows.flatMap((row) => {
    const rule = toSuggestRule(row);
    return rule ? [{ ...rule, name: row.name }] : [];
  });
  if (!rules.some((rule) => rule.action.splitTemplateId)) return rules;
  const templates = await listEntryTemplates(db);
  return rules.flatMap((rule): SuggestRule[] => {
    if (!rule.action.splitTemplateId) return [rule];
    const template = templates.find((item) => item.id === rule.action.splitTemplateId);
    return template?.body
      ? [{ ...rule, splitTemplate: { name: template.name, lines: template.body.lines } }]
      : [];
  });
}
