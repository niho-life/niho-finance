import { DEAL_EXPORT_LABELS } from "@niho-finance/db";
import type { AuditLogRow } from "@niho-finance/db";
import {
  ACCOUNTING_METHOD_LABELS,
  ACCOUNT_KIND_LABELS,
  CONSUMPTION_TAX_METHOD_LABELS,
  ENTRY_STATUS_LABELS,
  FISCAL_YEAR_STATUS_LABELS,
  PARTNER_KIND_LABELS,
  WALLET_KIND_LABELS,
  getTaxCategory,
  visibleAuditAction,
  visibleAuditTarget,
} from "@niho-finance/ledger";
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

const FIELD_NAMES: Readonly<Record<string, string>> = {
  name: "氏名・名称",
  email: "メールアドレス",
  birthDate: "生年月日",
  basePay: "基本給",
  unitPay: "単価",
  payType: "給与形態",
  commuteDaily: "日額通勤手当",
  dailyWorkMinutes: "1 日の所定労働分",
  commuteAllowance: "通勤手当",
  residentTax: "住民税",
  dependents: "扶養親族等の数",
  employmentInsured: "雇用保険",
  socialInsured: "社会保険",
  insuredFrom: "資格取得日",
  healthSmr: "健康保険の標準報酬月額",
  pensionSmr: "厚生年金の標準報酬月額",
  taxColumn: "税額表の欄",
  hiredOn: "入社日",
  leftOn: "退職日",
  number: "番号",
  bankName: "金融機関名",
  branchName: "支店名",
  accountNumber: "口座番号",
  holderKana: "口座名義",
  address: "住所",
  postalCode: "郵便番号",
  phone: "電話番号",
  kind: "種類",
  role: "権限",
  status: "状態",
  isActive: "有効",
  no: "番号",
  amount: "金額",
  count: "件数",
  day: "日",
  entryDate: "取引日",
  txnDate: "取引年月日",
  startDate: "開始日",
  endDate: "終了日",
  lockedThrough: "締め日",
  externalId: "先方の番号",
  scopes: "権限",
  prefix: "キーの先頭",
  description: "摘要",
  note: "メモ",
  originalName: "ファイル名",
  accountId: "科目",
  subAccountId: "補助科目",
  partnerId: "取引先",
  segmentId: "セグメント",
  employeeId: "従業員",
  walletId: "口座",
  documentId: "証憑",
  defaultSegmentId: "既定セグメント",
  taxCategoryCode: "税区分",
  defaultTaxCategoryCode: "既定の税区分",
  accountingMethod: "経理方式",
  consumptionTax: "消費税の申告方式",
  field: "閲覧項目",
  reason: "理由",
  rows: "明細",
  lines: "内訳",
  filters: "絞り込み",
  items: "内訳",
};

const VALUES: Readonly<Record<string, string>> = {
  ...ACCOUNTING_METHOD_LABELS,
  ...ACCOUNT_KIND_LABELS,
  ...CONSUMPTION_TAX_METHOD_LABELS,
  ...ENTRY_STATUS_LABELS,
  ...FISCAL_YEAR_STATUS_LABELS,
  ...PARTNER_KIND_LABELS,
  ...WALLET_KIND_LABELS,
  owner: "管理者",
  accountant: "経理担当",
  officer: "役員",
  employee: "従業員",
  kou: "甲欄",
  otsu: "乙欄",
  inbox: "未紐づけ",
  linked: "紐づけ済み",
  debit: "借方",
  credit: "貸方",
  monthly: "毎月",
  yearly: "毎年",
  audit_log_export: "監査ログの機微な値",
};
const TEXT_FIELDS = new Set([
  "name",
  "description",
  "note",
  "originalName",
  "reason",
  "externalId",
  "prefix",
]);
const SENSITIVE_FIELDS = new Set([
  "email",
  "birthDate",
  "basePay",
  "unitPay",
  "commuteAllowance",
  "residentTax",
  "dependents",
  "healthSmr",
  "pensionSmr",
  "address",
  "postalCode",
  "phone",
  "accountNumber",
  "holderKana",
]);

type AuditValue = AuditLogRow["before"];
function properties(value: AuditValue) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function displayValue(
  key: string,
  value: AuditValue,
  row: AuditLogRow,
  includeSensitive: boolean,
): string {
  if (value === null) return "なし";
  if (typeof value === "boolean") return value ? "はい" : "いいえ";
  if (typeof value === "number") return String(value);
  if (typeof value !== "string") return "変更あり";
  if (key === "id" || (key.endsWith("Id") && !TEXT_FIELDS.has(key)))
    return value === row.entityId && row.target ? row.target : "参照先";
  return (
    (key === "kind" && row.action === "export.download" ? DEAL_EXPORT_LABELS[value] : undefined) ??
    getTaxCategory(value)?.name ??
    (Object.hasOwn(VALUES, value) ? VALUES[value] : undefined) ??
    (/^-?\d+(?:[.\-/:T]\d+)*Z?$/.test(value) ||
    TEXT_FIELDS.has(key) ||
    (includeSensitive && SENSITIVE_FIELDS.has(key))
      ? value
      : "変更あり")
  );
}

function isSensitive(row: AuditLogRow): boolean {
  const before = properties(row.before);
  const after = properties(row.after);
  return (
    /^(employee|payroll|personal_data|year_end|labor|retirement|transfer_batch|user|notification)/.test(
      row.entity,
    ) ||
    before.isIndividual === true ||
    after.isIndividual === true ||
    [...Object.keys(before), ...Object.keys(after)].some((key) => SENSITIVE_FIELDS.has(key))
  );
}

function describeChanges(row: AuditLogRow, includeSensitive: boolean): string {
  const sensitive = isSensitive(row);
  const before = properties(row.before);
  const after = properties(row.after);
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => key !== "id" && !["createdAt", "updatedAt"].includes(key))
    .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
  const details = keys.flatMap((key) => {
    const label = Object.hasOwn(FIELD_NAMES, key) ? FIELD_NAMES[key] : undefined;
    if (!label) return [];
    if (sensitive && !includeSensitive) return [label];
    const old = before[key];
    const updated = after[key];
    const values = [
      old === undefined ? null : displayValue(key, old, row, includeSensitive),
      updated === undefined ? null : displayValue(key, updated, row, includeSensitive),
    ].filter((value) => value !== null);
    return [`${label} ${values.join(" → ")}`];
  });
  if (details.length < keys.length) details.push("その他の項目");
  return [sensitive && !includeSensitive ? null : row.reason, ...details]
    .filter(Boolean)
    .join("\n");
}

export function auditLogCsv(
  rows: readonly AuditLogRow[],
  actors: Readonly<Record<string, string>> = {},
  includeSensitive = false,
): Uint8Array {
  return encodeCsv(
    csvText([
      ["日時", "実行者", "操作", "対象", "内容"],
      ...rows.map((row) =>
        [
          formatDateTime(row.at),
          actors[row.actor] ?? displayActor(row.actor),
          visibleAuditAction(row.action),
          visibleAuditTarget(row.entity, !includeSensitive && isSensitive(row) ? null : row.target),
          describeChanges(row, includeSensitive),
        ].map(spreadsheetText),
      ),
    ]),
    "utf8",
  );
}
