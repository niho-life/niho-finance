export const FILING_PREPARATION = [
  {
    key: "founding.etax-registration",
    label: "e-Tax の開始届出",
    url: "https://www.e-tax.nta.go.jp/start/index.html",
  },
  {
    key: "founding.eltax-registration",
    label: "eLTAX の利用届出",
    url: "https://www.eltax.lta.go.jp/documents/00059/",
  },
  {
    key: "founding.filing-certificate",
    label: "電子証明書の準備",
    url: "https://www.e-tax.nta.go.jp/hojin.html",
  },
] as const;
export const FILING_DEADLINE_KEY = "annual.tax-filing";

export const FILING_TASK_GROUPS = [
  {
    key: "corporate",
    label: "法人税（e-Tax ソフト）",
    tasks: [
      { key: "corporate-financials", label: "財務諸表 CSV を取り込む" },
      { key: "corporate-schedules", label: "別表を入力" },
      { key: "corporate-breakdown", label: "勘定科目内訳明細書を取り込む" },
      { key: "corporate-overview", label: "法人事業概況説明書を入力" },
      { key: "corporate-benefits", label: "適用額明細書を入力" },
      { key: "corporate-send", label: "署名して送信" },
    ],
  },
  {
    key: "local",
    label: "地方税（PCdesk）",
    tasks: [
      { key: "local-prefecture", label: "第六号様式を入力" },
      { key: "local-municipality", label: "第二十号様式を入力" },
      { key: "local-send", label: "署名して送信" },
    ],
  },
  {
    key: "consumption",
    label: "消費税（e-Tax ソフト）",
    tasks: [
      { key: "consumption-return", label: "申告書と付表を入力" },
      { key: "consumption-send", label: "署名して送信" },
    ],
  },
] as const;

export const FILING_RECEIPTS = [
  { key: "corporate", group: "corporate", label: "法人税の受信通知" },
  { key: "prefecture", group: "local", label: "都道府県の受信通知" },
  { key: "municipality", group: "local", label: "市町村の受信通知" },
  { key: "consumption", group: "consumption", label: "消費税の受信通知" },
] as const;

export type FilingTaskKey = (typeof FILING_TASK_GROUPS)[number]["tasks"][number]["key"];
export type FilingReceiptKey = (typeof FILING_RECEIPTS)[number]["key"];

export interface FilingScope {
  /** 第二十号様式. A company in the 23 wards files the 都民税 on 第六号様式 only. */
  municipality: boolean;
  consumption: boolean;
}

/** The groups of steps a year goes through. */
export function filingTaskGroups({ municipality, consumption }: FilingScope) {
  return FILING_TASK_GROUPS.filter((group) => group.key !== "consumption" || consumption).map(
    (group) => ({
      ...group,
      tasks: group.tasks.filter(
        (task): boolean => task.key !== "local-municipality" || municipality,
      ),
    }),
  );
}

/** The notices a year collects. */
export function filingReceipts({ municipality, consumption }: FilingScope) {
  return FILING_RECEIPTS.filter(
    (receipt) =>
      (receipt.key !== "municipality" || municipality) &&
      (receipt.key !== "consumption" || consumption),
  );
}
