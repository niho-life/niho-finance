/** 給与などは工数から集めるため、仕訳の費用から除く。 */
export const DEAL_PROFIT_EXCLUDED_CODES: ReadonlySet<string> = new Set([
  "5200",
  "5210",
  "5215",
  "5220",
  "5240",
  "5250",
]);

export { CORPORATE_SEGMENT_CODE } from "./chart-template";
import { SEGMENT_CODES, type SegmentCode } from "./chart-template";
import type { DepreciationMethod } from "./depreciation-methods";
import { PAYABLE_AUDIT_ACTION_LABELS } from "./payable-audit";
import type { TaxDirection } from "./tax-categories";
import type {
  AccountGroup,
  AccountingMethod,
  AccountKind,
  ConsumptionTaxMethod,
  EntryKind,
  EntryStatus,
  FiscalYearStatus,
  SourceKind,
} from "./types";

/**
 * Settings vocabulary shared by the repository and the screens: owner-facing labels of the
 * enum values (never shown raw, 05-ui-ux §4) and the rules that tie them together.
 */

export const ACCOUNT_KIND_LABELS: Readonly<Record<AccountKind, string>> = {
  asset: "資産",
  liability: "負債",
  equity: "純資産",
  revenue: "収益",
  expense: "費用",
  internal: "内部",
};

/** Statement groups an account of each kind may be shown under (決算書の表示区分). */
export const ACCOUNT_GROUPS_BY_KIND: Readonly<Record<AccountKind, readonly AccountGroup[]>> = {
  asset: ["current_assets", "fixed_assets", "deferred_assets"],
  liability: ["current_liabilities", "fixed_liabilities"],
  equity: ["shareholders_equity"],
  revenue: ["sales", "non_operating_income", "extraordinary_income"],
  expense: [
    "cost_of_sales",
    "sga",
    "non_operating_expenses",
    "extraordinary_losses",
    "income_taxes",
  ],
  internal: ["internal"],
};

export function isAccountGroupOf(kind: AccountKind, group: AccountGroup): boolean {
  return ACCOUNT_GROUPS_BY_KIND[kind].includes(group);
}

/** Account codes are 4 digits; the first digit tells the kind (01-domain-model §1). */
export const ACCOUNT_CODE_PATTERN = /^\d{4}$/;

/** 1xxx 資産 / 2xxx 負債 / 3xxx 純資産 / 4xxx 収益 / 5xxx–8xxx 費用 / 9xxx 内部. `null` for 0xxx. */
export function accountKindForCode(code: string): AccountKind | null {
  if (!ACCOUNT_CODE_PATTERN.test(code)) return null;
  switch (code.charAt(0)) {
    case "1":
      return "asset";
    case "2":
      return "liability";
    case "3":
      return "equity";
    case "4":
      return "revenue";
    case "5":
    case "6":
    case "7":
    case "8":
      return "expense";
    case "9":
      return "internal";
    default:
      return null;
  }
}

export const WALLET_KINDS = ["bank", "card", "cash", "stripe", "owner", "other"] as const;
/** `owner` is the officer's advances and loans to the company (役員立替). */
export type WalletKind = (typeof WALLET_KINDS)[number];

export const WALLET_KIND_LABELS: Readonly<Record<WalletKind, string>> = {
  bank: "銀行",
  card: "カード",
  cash: "現金",
  stripe: "Stripe",
  owner: "役員立替",
  other: "その他",
};

/** Account a new wallet posts to (02-accounting-rules §2). `other` has no default: it is chosen. */
export const WALLET_DEFAULT_ACCOUNT_CODES: Readonly<Record<WalletKind, string | null>> = {
  bank: "1100",
  card: "2100",
  cash: "1000",
  stripe: "1150",
  owner: "2400",
  other: null,
};

export function isWalletKind(value: unknown): value is WalletKind {
  return typeof value === "string" && (WALLET_KINDS as readonly string[]).includes(value);
}

export const PARTNER_KINDS = ["customer", "vendor", "both", "other"] as const;
export type PartnerKind = (typeof PARTNER_KINDS)[number];

export const PARTNER_HONORIFICS = ["company", "individual", "none"] as const;
export type PartnerHonorific = (typeof PARTNER_HONORIFICS)[number];

export const FEE_WITHHOLDING_KINDS = ["creative", "professional", "judicial_scrivener"] as const;
export type FeeWithholdingKind = (typeof FEE_WITHHOLDING_KINDS)[number];

export const FEE_WITHHOLDING_LABELS: Record<FeeWithholdingKind, string> = {
  creative: "原稿・デザイン・講演など",
  professional: "弁護士・税理士など",
  judicial_scrivener: "司法書士など",
};

export const FEE_TREATMENT_LABELS = {
  none: "対象外（システム開発など）",
  ...FEE_WITHHOLDING_LABELS,
  unknown: "確かめる",
} as const;

export function partnerHonorific(explicit: string | null, personal: boolean): PartnerHonorific {
  if (explicit === "company" || explicit === "individual" || explicit === "none") return explicit;
  return personal ? "individual" : "company";
}

export const PARTNER_KIND_LABELS: Readonly<Record<PartnerKind, string>> = {
  customer: "顧客",
  vendor: "仕入先",
  both: "両方",
  other: "その他",
};

export const CONSUMPTION_TAX_METHOD_LABELS: Readonly<Record<ConsumptionTaxMethod, string>> = {
  exempt: "免税",
  general: "本則課税",
  simplified: "簡易課税",
};

export const ACCOUNTING_METHOD_LABELS: Readonly<Record<AccountingMethod, string>> = {
  tax_inclusive: "税込経理",
  tax_exclusive: "税抜経理",
};

/** Exempt years are always tax-inclusive; taxable years default to tax-exclusive (02 §3). */
export function defaultAccountingMethod(consumptionTax: ConsumptionTaxMethod): AccountingMethod {
  return consumptionTax === "exempt" ? "tax_inclusive" : "tax_exclusive";
}

export const FISCAL_YEAR_STATUS_LABELS: Readonly<Record<FiscalYearStatus, string>> = {
  open: "進行中",
  closing: "決算中",
  closed: "締め済み",
};

export const TAX_DIRECTION_LABELS: Readonly<Record<TaxDirection, string>> = {
  sales: "売上",
  purchase: "仕入",
  none: "対象外",
};

/** The four standard codes are fixed because the chart and setup use them. */
export function isStandardSegmentCode(code: string): code is SegmentCode {
  return (SEGMENT_CODES as readonly string[]).includes(code);
}

/** Segment of the company as a whole (共通): opening entries and company-wide costs. */

// ---------------------------------------------------------------------------
// Journal entries and the audit log (11-transactions §3, §5, §8)
// ---------------------------------------------------------------------------

export const ENTRY_KIND_LABELS: Readonly<Record<EntryKind, string>> = {
  opening: "開始",
  normal: "通常",
  transfer: "振替",
  adjusting: "決算整理",
  closing: "決算振替",
  reversal: "反対仕訳",
};

/** 生成元 of an entry. `system` entries are the setup's opening entries. */
export const SOURCE_KIND_LABELS: Readonly<Record<SourceKind, string>> = {
  manual: "手入力",
  system: "初期設定",
  wallet_txn: "明細",
  stripe: "Stripe",
  invoice: "請求書",
  fixed_asset: "固定資産",
  recurring: "定期取引",
  import: "取込",
  payroll: "給与",
  year_end: "決算",
  expense: "立替精算",
};

export const ENTRY_STATUS_LABELS: Readonly<Record<EntryStatus, string>> = {
  posted: "登録済み",
  voided: "取消済み",
};

/** Actions with a label of their own (`<entity>.<verb>`). */
export const AUDIT_ACTION_LABELS: Readonly<Record<string, string>> = {
  "journal_entry.post": "仕訳の登録",
  "journal_entry.void": "仕訳の取消",
  "journal_entry.correct": "仕訳の訂正",
  "fiscal_year.close": "締め",
  "fiscal_year.reopen": "締めを戻す",
  "fiscal_year.start_adjusting": "決算整理を始める",
  "fiscal_year.cancel_adjusting": "決算整理をやめる",
  "fiscal_year.close_year": "期末の締め",
  "fiscal_year.reopen_year": "期末の締めを戻す",
  "fiscal_year.check": "決算の確認",
  "fiscal_year.period_update": "期間の変更",
  "company.chat": "チャットへの通知の変更",
  "company.founded_on_update": "設立日の変更",
  "company.fiscal_year_end_month_update": "決算月の変更",
  "fixed_asset.void": "固定資産の登録の取消",
  "fixed_asset.dispose": "固定資産の除却・売却",
  "carried_deferred_asset.save": "繰延資産の引き継ぎ",
  "setup.skip": "初期設定を後回し",
  // 初月のガイド (10 §3.1)
  "setup.guide_check": "はじめの手順を済みにする",
  "setup.guide_uncheck": "はじめの手順を未了に戻す",
  "setup.guide_show": "はじめの手順を表示",
  "setup.guide_close": "はじめの手順を閉じる",
  "standard_data.bootstrap": "標準データの投入",
  "document.create": "証憑の保存",
  "document.update": "証憑の変更",
  "document.link": "証憑の紐づけ",
  "document.unlink": "証憑の紐づけを外す",
  "document.void": "証憑の無効化",
  "document.export": "索引簿の書き出し",
  "document.timestamp_request": "タイムスタンプの依頼",
  "document.timestamp_send": "タイムスタンプの送信",
  "document.timestamp_verify": "タイムスタンプの確認",
  "document.archive.download": "選んだ証憑の書き出し",
  "document.retention.update": "保存期限の設定",
  "document.split": "証憑の分割",
  "document.split.suggest": "証憑の分割候補",
  "document.split.dismiss": "証憑を分割しない",
  "export.download": "書き出し",
  "audit_log.export": "監査ログの書き出し",
  "journal_entry.asset_expense.keep": "消耗品として記録",
  "comment.post": "コメントの投稿",
  "comment.resolve": "コメントを解決済みにする",
  "review_check.confirm": "点検の確認",
  "review_check.hide": "点検を非表示にする",
  "review_check.show": "点検の表示を戻す",
  "records_policy.save": "証憑の規程の保存",
  // 請求 (18-invoicing §1)
  "invoice.create": "書類の作成",
  "invoice.update": "書類の変更",
  "invoice.discard": "下書きの破棄",
  "invoice.issue": "書類の発行",
  "invoice.send": "書類の送付",
  "invoice.pay": "入金の登録",
  "invoice.cancel_payment": "入金の取消",
  "invoice.void": "書類の無効",
  "invoice.attach_pdf": "PDF の保存",
  "invoice.card_link": "支払いページの更新",
  "invoice.skip_card": "カード決済を外す",
  "company.invoice_payment_methods": "お支払い方法の初めの状態の変更",
  // 定期請求 (18 §14.6): 追加 comes from the shared verb.
  "recurring_invoice.update": "編集",
  "recurring_invoice.automation": "自動処理",
  "recurring_invoice.pause": "停止",
  "recurring_invoice.resume": "再開",
  // 領収書 (18 §15.5): mixed into the invoice's history, so they say 領収書.
  "receipt.issue": "領収書の発行",
  "receipt.attach_pdf": "領収書の PDF の保存",
  "receipt.link": "領収書と取引の紐づけ",
  "receipt.void": "領収書の無効",
  // 契約書 (37-contracts)
  "contract.create": "契約書の登録",
  "contract.update": "契約書の変更",
  "contract.continue": "続けることの確認",
  "contract.extend": "契約期間の延長",
  "contract.end": "契約の終了日の登録",
  "contract.reopen": "契約の終了の取消",
  "contract.remove": "契約書の削除",
  "contract.restore": "契約書の復元",
  // カレンダー (39-calendar)
  "calendar_feed.issue": "カレンダーの URL の発行",
  "calendar_feed.update": "カレンダーの予定の変更",
  "calendar_feed.revoke": "カレンダーの URL の停止",
  // 資料 (40-library)
  "library.create": "資料の追加",
  "library.version": "資料の版の追加",
  "library.restoreVersion": "資料の版の復元",
  "library.rename": "資料の名前の変更",
  "library.move": "資料の移動",
  "library.access": "資料の権限の変更",
  "library.trash": "資料の削除",
  "library.restore": "資料の復元",
  "library.takeover": "資料の編集の引き継ぎ",
  "library.linked": "資料の紐付け",
  "library.unlinked": "資料の紐付けの解除",
  "library.export": "資料の書き出し",
  "library.comment.add": "資料へのコメント",
  "library.comment.edit": "コメントの変更",
  "library.comment.delete": "コメントの削除",
  "library.comment.resolve": "コメントの解決",
  "library.comment.reopen": "コメントの解決の取消",
  "library.confirmation_requested": "資料の確認の依頼",
  "library.confirmation_reminded": "資料の確認の催促",
  "library.confirmation_ended": "資料の確認の終了",
  "library.confirmed": "資料の確認",
  // AI との連携 (45-ai)
  "ai.settings": "AI との連携の変更",
  "ai.connect": "AI の接続",
  "ai.revoke": "AI の切断",
  "ai.read": "AI による閲覧",
  // 支払 (25-payables §1)
  ...PAYABLE_AUDIT_ACTION_LABELS,
  "manual_open_trade.create": "後日入出金の登録",
  "manual_open_trade.settle": "入出金の登録",
  "manual_open_trade.cancel_settlement": "入出金の取消",
  "manual_open_trade.cancel": "後日入出金の取消",
  "journal_import.register": "仕訳の引き継ぎ",
  "journal_import.void": "仕訳の引き継ぎの取消",
  "import_batch.cancel": "取込の取消",
  "import_batch.import": "明細の取込",
  "import_batch.sync": "明細の同期",
  "wallet.update_importer": "取込形式の変更",
  "wallet.update_statement_source": "明細の取り寄せの設定",
  "wallet.statement_none": "取引なしの記録",
  "wallet.clear_statement_none": "取引なしの取り消し",
  // 銀行 API (19-bank-api §6.3)
  "wallet.authorize_bank": "銀行 API の認可",
  "wallet.connect_bank": "銀行 API の接続",
  "wallet.disconnect_bank": "銀行 API の接続を外す",
  "wallet.require_bank_reauth": "銀行 API の再接続が必要",
  "stripe_account_link.create": "Stripe の接続",
  "stripe_account_link.update": "Stripe の接続の変更",
  "stripe_account_link.delete": "Stripe の接続を外す",
  "tax_rate_rule.delete": "税率規則の削除",
  "wallet_transaction.register": "明細の登録",
  "wallet_transaction.transfer": "明細の振替",
  "wallet_transaction.ignore": "明細の無視",
  "wallet_transaction.reopen": "明細を未処理に戻す",
  "wallet_transaction.update": "明細のメモ",
  "entry_template.create": "テンプレートに保存",
  "entry_template.rename": "テンプレートの名前変更",
  "entry_template.deactivate": "テンプレートの使用停止",
  "rule.apply": "ルールの適用",
  "rule.suggestion.dismiss": "ルールの提案を保留",
  "employee.create": "従業員の追加",
  "employee.update": "従業員の変更",
  "attendance_closing.close": "勤怠の締め",
  "attendance_closing.reopen": "勤怠の締めの解除",
  "attendance_day_override.update": "日の区分の変更",
  "leave_request.request": "休暇の申請",
  "leave_request.approved": "休暇申請の承認",
  "leave_request.returned": "休暇申請の差戻し",
  "leave_request.withdrawn": "休暇申請の取下げ",
  "leave_request.cancel": "休暇の取消",
  "attendance_day.leave": "休暇の記録",
  "payroll_run.confirm": "支給の確定",
  "payroll_payment.post": "納付の登録",
  // 定期取引からの登録 (21-cashflow §10.5)
  "recurring_item.post": "定期取引の登録",
  "payroll_bonus_run.confirm": "賞与の確定",
  // 年末調整 (22-payroll §11.4)
  "payroll_year_end_declaration.save": "年末調整の申告の保存",
  "payroll_year_end_declaration.encrypt_addresses": "年末調整の住所を暗号化",
  "payroll_year_end.confirm": "年末調整の確定",
  "calendar_item.complete": "完了にする",
  // 期限 (24-calendar §2)
  "calendar_item.reopen": "未完了に戻す",
  "calendar_item.notify": "期限の通知",
  "calendar_item.delete": "期限の削除",
  // 利用者 (23 §4): 追加 / 変更 come from the shared verbs.
  "customer.create": "顧客の追加",
  "customer.update": "顧客の変更",
  "customer.partner": "顧客の取引先の変更",
  "customer.delete": "顧客の削除",
  "customer.restore": "顧客の復元",
  "customer.merge": "顧客の統合",
  "customer.merge.undo": "顧客の統合の取り消し",
  "customer.erase": "個人情報の消去",
  "customer_distinct.create": "別の顧客として残す",
  "customer_distinct.undo": "重複の候補に戻す",
  "user.customer_mail": "朝のメールの変更",
  "customer_import.create": "顧客の取り込み",
  "customer_import.undo": "顧客の取り消し",
  "customer_contact.create": "連絡先の追加",
  "customer_contact.update": "連絡先の変更",
  "customer_contact.delete": "連絡先の削除",
  "customer_record.create": "対応の記録の追加",
  "customer_record.update": "対応の記録の変更",
  "customer_record.delete": "対応の記録の削除",
  "customer_task.create": "次の予定の追加",
  "customer_task.update": "次の予定の変更",
  "customer_task.delete": "次の予定の削除",
  "customer_task.complete": "次の予定の完了",
  "customer_task.reopen": "次の予定の完了の取消",
  "deal_order.create": "受注の追加",
  "deal_order.update": "受注の変更",
  "deal_order.delete": "受注の削除",
  "deal_fee.create": "成果報酬の設定の追加",
  "deal_fee.update": "成果報酬の設定の変更",
  "deal_fee.delete": "成果報酬の設定の削除",
  "deal_fee_result.create": "成果報酬の成果の追加",
  "deal_fee_result.update": "成果報酬の成果の変更",
  "deal_fee_result.delete": "成果報酬の成果の削除",
  "deal_fee_result.confirm": "成果報酬の確認",
  "deal_fee_result.cancel": "成果の取消",
  "deal_fee_result.restore": "成果の取消の撤回",
  "deal_fee_result.invoice": "成果報酬の下書き作成",
  "deal_item.create": "案件の手入力の追加",
  "deal_item.update": "案件の手入力の変更",
  "deal_item.delete": "案件の手入力の削除",
  "work_hour.save": "工数の保存",
  "work_category.create": "社内業務の追加",
  "work_category.update": "社内業務の変更",
  "hour_rate.create": "時間単価の追加",
  "hour_rate.update": "時間単価の変更",
  "hour_rate.delete": "時間単価の削除",
  "deal_hours.save": "案件の工数設定",
  "company.hours_close": "工数の確定",
  "company.hours_reopen": "工数の確定の解除",
  "deal_plan.create": "案件の予定の追加",
  "deal_plan.update": "案件の予定の変更",
  "deal_plan.delete": "案件の予定の削除",
  "deal_link.create": "案件への紐付け",
  "deal_link.update": "案件への配分の変更",
  "deal_link.delete": "案件からの取り外し",
  "deal.create": "案件の追加",
  "deal.update": "案件の変更",
  "deal.delete": "案件の削除",
  "deal.restore": "案件の復元",
  "deal.stage": "案件のフェーズ変更",
  "deal_stage.create": "フェーズの追加",
  "deal_stage.update": "フェーズの変更",
  "deal_stage.reorder": "フェーズの並び替え",
  "deal_stage.deactivate": "フェーズの使用停止",
  "deal_stage.reactivate": "フェーズの使用再開",
  "user.deactivate": "無効にする",
  "user.expense_approver": "既定の承認者を変更",
  "user.invite": "招待",
  "user.accept_invitation": "初回利用",
  "user.reactivate": "有効にする",
  "expense_report.create": "下書き",
  "expense_report.update": "変更",
  "expense_report.submit": "申請",
  "expense_report.withdraw": "申請を取り消し",
  "expense_report.approve": "承認",
  "expense_report.return": "差戻し",
  "expense_report.reject": "却下",
  "expense_report.void": "取消",
  "expense_report.pay": "支払",
  "expense_report.unpay": "支払の取消",
  "expense_item.create": "追加",
  "expense_item.update": "変更",
  "expense_item.bootstrap": "既定の種類を登録",
  "notification.pending": "再送予定",
  "notification.sent": "送信",
  "notification.failed": "送信失敗",
  "notification.uncertain": "送信結果を確認",
  "notification.skipped": "対象外",
  "personal_data.view": "表示",
  "personal_data.export": "書き出し",
  "personal_data.purge": "保管期間満了",
  // 立替精算 (23 §5.2)
  "card_receipt.submit": "提出",
  "card_receipt.withdraw": "取下げ",
  "expense_claim.submit": "提出",
  "expense_claim.pay": "支払",
  "expense_claim.unpay": "支払の取消",
  "expense_claim.void": "取消",
  // 外部連携 (27-platform §5.1): 追加 / 変更 come from the shared verbs.
  "integration.activate": "連携の再開",
  "integration.deactivate": "連携の停止",
  "integration.issue_key": "キーの発行",
  "integration.revoke_key": "キーの失効",
  "partner.external_id": "先方の番号の変更",
  // 読み取りと照合 (20-reader §1)
  "document.read": "証憑の読み取り",
  "partner.registry_check": "登録番号の照合",
};

/** Verbs shared by every entity: `account.create` → 追加, `wallet.deactivate` → 無効化. */
const AUDIT_VERB_LABELS: Readonly<Record<string, string>> = {
  create: "追加",
  update: "変更",
  activate: "有効化",
  deactivate: "無効化",
  enable: "有効化",
  disable: "無効化",
};

/** The owner-facing label of an audit action, or `null` when there is none (shown as is, muted). */
export function auditActionLabel(action: string): string | null {
  const own = AUDIT_ACTION_LABELS[action];
  if (own) return own;
  const verb = action.slice(action.lastIndexOf(".") + 1);
  return action.includes(".") ? (AUDIT_VERB_LABELS[verb] ?? null) : null;
}

export const AUDIT_OPERATIONS = ["record", "correction", "closing", "settings", "export"] as const;
export type AuditOperation = (typeof AUDIT_OPERATIONS)[number];

export const AUDIT_OPERATION_LABELS: Readonly<Record<AuditOperation, string>> = {
  record: "登録",
  correction: "訂正と取消",
  closing: "締めと締めの取消",
  settings: "設定の変更",
  export: "書き出し",
};

export function auditOperationOf(action: string): AuditOperation {
  if (
    action.startsWith("export.") ||
    action.endsWith(".export") ||
    action === "document.archive.download"
  )
    return "export";
  if (/^fiscal_year\.(?:close|reopen|start_adjusting|cancel_adjusting)/.test(action))
    return "closing";
  if (/\.(?:correct|void|cancel|undo|unpay|discard|replace|unlink)(?:[._]|$)/.test(action))
    return "correction";
  if (
    /^(?:company|account|sub_account|tax_rate_rule|wallet|partner|segment|memo_tag|rule|entry_template|user|integration|setup|standard_data|records_policy|fiscal_year)\./.test(
      action,
    ) ||
    /^(?:document\.retention\.update|review_check\.(?:hide|show)|ai\.settings)$/.test(action)
  )
    return "settings";
  return "record";
}

export function visibleAuditAction(action: string): string {
  return auditActionLabel(action) ?? AUDIT_OPERATION_LABELS[auditOperationOf(action)];
}

export function visibleAuditTarget(entity: string, target: string | null): string {
  return target ?? (isAuditEntity(entity) ? AUDIT_ENTITY_LABELS[entity] : "その他");
}

/**
 * The targets the audit log can be narrowed to (11 §8), in the order of the filter. `setup` has no
 * rows of its own: the setup's choices are recorded on the company with `setup.*` actions.
 */
export const AUDIT_ENTITIES = [
  "journal_entry",
  "fiscal_year",
  "fixed_asset",
  "company",
  "account",
  "sub_account",
  "tax_rate_rule",
  "wallet",
  "customer",
  "customer_contact",
  "customer_merge",
  "customer_distinct",
  "customer_import",
  "deal_stage",
  "deal",
  "deal_stage_change",
  "deal_order",
  "deal_fee",
  "deal_fee_result",
  "deal_item",
  "work_hour",
  "work_category",
  "hour_rate",
  "deal_hours",
  "deal_plan",
  "deal_link",
  "customer_record",
  "customer_record_version",
  "customer_task",
  "partner",
  "document",
  "segment",
  "memo_tag",
  "recurring_item",
  "standard_data",
  "review_check",
  "comment",
  "export",
  "setup",
  "invoice",
  "recurring_invoice",
  "receipt",
  "journal_import",
  "import_batch",
  "stripe_account_link",
  "wallet_transaction",
  "rule",
  "entry_template",
  "employee",
  "attendance_closing",
  "attendance_day_override",
  "leave_request",
  "payroll_run",
  "calendar_item",
  "payable",
  "manual_open_trade",
  "user",
  "integration",
  "personal_data",
  "notification",
  "card_receipt",
  "expense_claim",
  "expense_item",
  "expense_report",
  "payroll_bonus_run",
  "payroll_year_end_declaration",
  "payroll_year_end",
  "contract",
  "calendar_feed",
  "library",
  "workflow_request",
  "workflow_form",
  "ai_connection",
] as const;
export type AuditEntity = (typeof AUDIT_ENTITIES)[number];

export const AUDIT_ENTITY_LABELS: Readonly<Record<AuditEntity, string>> = {
  journal_entry: "仕訳",
  fiscal_year: "会計期間",
  fixed_asset: "固定資産",
  company: "会社情報",
  account: "勘定科目",
  sub_account: "補助科目",
  tax_rate_rule: "税率規則",
  wallet: "口座",
  customer: "顧客",
  customer_merge: "顧客の統合",
  customer_distinct: "別の顧客",
  customer_import: "顧客の取り込み",
  customer_contact: "連絡先",
  deal_stage: "フェーズ",
  deal: "案件",
  deal_order: "受注",
  deal_link: "案件への紐付け",
  deal_fee: "成果報酬の設定",
  deal_fee_result: "成果報酬の成果",
  deal_item: "案件の手入力",
  work_hour: "工数",
  work_category: "社内業務",
  hour_rate: "時間単価",
  deal_hours: "案件の工数",
  deal_plan: "案件の予定",
  deal_stage_change: "フェーズの変化",
  customer_record: "対応の記録",
  customer_record_version: "直す前の記録",
  customer_task: "次の予定",
  partner: "取引先",
  document: "証憑",
  segment: "セグメント",
  memo_tag: "タグ",
  recurring_item: "定期取引",
  standard_data: "標準データ",
  review_check: "帳簿の点検",
  comment: "コメント",
  export: "書き出し",
  setup: "初期設定",
  invoice: "請求",
  recurring_invoice: "定期請求",
  receipt: "領収書",
  journal_import: "仕訳の引き継ぎ",
  import_batch: "取込",
  stripe_account_link: "Stripe の接続",
  wallet_transaction: "明細",
  rule: "ルール",
  entry_template: "取引テンプレート",
  employee: "従業員",
  attendance_closing: "勤怠の締め",
  attendance_day_override: "日の区分",
  leave_request: "休暇申請",
  payroll_run: "給与の支給",
  calendar_item: "期限",
  payable: "支払",
  manual_open_trade: "後日入出金",
  user: "利用者",
  integration: "連携先",
  personal_data: "個人情報",
  notification: "通知",
  card_receipt: "会社のカードの領収書",
  expense_claim: "立替精算",
  expense_item: "経費の種類",
  expense_report: "立替精算の申請",
  payroll_bonus_run: "賞与",
  payroll_year_end_declaration: "年末調整の申告",
  payroll_year_end: "年末調整",
  contract: "契約書",
  calendar_feed: "カレンダーの URL",
  library: "資料",
  workflow_request: "稟議・届出",
  workflow_form: "申請の様式",
  ai_connection: "AI との接続",
};

export function isAuditEntity(value: unknown): value is AuditEntity {
  return typeof value === "string" && (AUDIT_ENTITIES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// 決算 (16-year-end §4.1)
// ---------------------------------------------------------------------------

export const DEPRECIATION_METHOD_LABELS: Readonly<Record<DepreciationMethod, string>> = {
  straight_line: "定額法",
  manual_annual: "年額を入力",
  declining_balance: "定率法",
  immediate: "即時償却",
  lump_sum_3y: "一括償却（3 年）",
};
