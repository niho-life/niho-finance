import type { AuditLogRow } from "@niho-finance/db";
import { visibleAuditAction, visibleAuditTarget } from "@niho-finance/ledger";
import { csvText, encodeCsv } from "@niho-finance/reports";
import { displayActor, formatDateTime } from "@/lib/format";

function spreadsheetText(value: string): string {
  return /^[\s\uFEFF]*[=+\-@]|^[\r\n\t]/u.test(value) ? "'" + value : value;
}

export function auditViewCsv(
  columns: readonly string[],
  rows: readonly (readonly string[])[],
): Uint8Array {
  return encodeCsv(csvText([columns, ...rows.map((row) => row.map(spreadsheetText))]), "utf8");
}

export function auditLogCsv(
  rows: readonly AuditLogRow[],
  actors: Readonly<Record<string, string>> = {},
): Uint8Array {
  return encodeCsv(
    csvText([
      ["日時", "実行者", "操作", "対象", "内容"],
      ...rows.map((row) =>
        [
          formatDateTime(row.at),
          actors[row.actor] ?? displayActor(row.actor),
          visibleAuditAction(row.action),
          visibleAuditTarget(row.entity, row.target),
          [
            row.reason,
            row.before === null ? null : `変更前 ${JSON.stringify(row.before)}`,
            row.after === null ? null : `変更後 ${JSON.stringify(row.after)}`,
          ]
            .filter(Boolean)
            .join("\n"),
        ].map(spreadsheetText),
      ),
    ]),
    "utf8",
  );
}
