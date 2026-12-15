"use client";

import type { StatementRuleSuggestion } from "@niho-finance/db";
import { useTransition } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { ruleSuggestionHref } from "../settings/rules/rule-values";
import { dismissRuleSuggestionAction } from "../statements/actions";

export function RuleSuggestion({
  suggestion,
  otherCount,
}: {
  suggestion: StatementRuleSuggestion;
  otherCount: number;
}) {
  const [pending, startTransition] = useTransition();
  const toast = useToast();
  function dismiss() {
    startTransition(async () => {
      const result = await dismissRuleSuggestionAction(suggestion.statementId);
      if (result.ok) toast("ルールの提案を90日間保留しました");
      else toast(result.error, { tone: "error" });
    });
  }
  return (
    <aside
      aria-label="ルールの提案"
      className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-card border border-border px-3 py-2 text-[13px]"
    >
      <div className="min-w-0 grow basis-48">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <strong>ルールにしますか</strong>
          {otherCount > 0 ? <span className="text-muted">ほか {otherCount} 件</span> : null}
        </div>
        <p className="mt-0.5 break-words text-muted">
          {suggestion.walletName}の「{suggestion.sampleDescription}」を、3 回とも{" "}
          {suggestion.accountName}
          {suggestion.partnerName ? `・${suggestion.partnerName}` : ""} で記録しています。
        </p>
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-1">
        <Button size="sm" variant="ghost" onClick={dismiss} disabled={pending}>
          今はしない
        </Button>
        <ButtonLink size="sm" variant="primary" href={ruleSuggestionHref(suggestion.statementId)}>
          ルールを作る
        </ButtonLink>
      </div>
    </aside>
  );
}
