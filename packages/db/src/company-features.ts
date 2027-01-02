import { features } from "./features";
import { CORPORATE_SEGMENT_CODE, type JournalLineInput } from "@niho-finance/ledger";
import type { Db } from "./audit";
import { todayInJapan, toDbDate } from "./dates";

export function usesSegments(segments: readonly { isActive: boolean }[]) {
  return segments.filter((segment) => segment.isActive).length >= 2;
}

function activeSegments(db: Db) {
  return db.segment.findMany({
    where: { isActive: true },
    take: 2,
    select: { id: true, code: true, isActive: true },
  });
}

interface FeatureDefinition {
  key: string;
  column: string;
  label: string;
  contents: string;
  initial: boolean;
  requires?: string;
}

function defineFeatures<const T extends readonly FeatureDefinition[]>(list: T): T {
  return list;
}

/**
 * 使う機能 (10 §4.9), in the order of the settings. `column` is on the company; `requires` must be on
 * as well for the feature to count.
 */
export const COMPANY_FEATURES = defineFeatures([
  {
    key: "invoicing",
    column: "invoicingEnabled",
    label: "請求書・見積書",
    contents: "見積書・納品書・請求書・領収書、入金待ち",
    initial: true,
  },
  {
    key: "customers",
    column: "customersEnabled",
    label: "顧客・案件",
    contents: "顧客の台帳、対応の記録、次の予定、案件",
    initial: false,
  },
  {
    key: "dealProfit",
    column: "dealProfitEnabled",
    requires: "customers",
    label: "受注・粗利",
    contents:
      "案件ごとの受注、売上、原価、粗利と見込み。経費を申請する人にも、対象の案件の件名と顧客名が見えます",
    initial: false,
  },
  {
    key: "hours",
    column: "hoursEnabled",
    requires: "customers",
    label: "工数",
    contents:
      "案件と社内業務の時間を記録します。顧客を扱わない人にも、対象の案件の件名と顧客名が見えます",
    initial: false,
  },
  {
    key: "payables",
    column: "payablesEnabled",
    label: "支払予定・振込",
    contents: "受領した請求書、発注書・支払通知書、業務委託の契約",
    initial: true,
  },
  {
    key: "expenseRequests",
    column: "expenseRequestsEnabled",
    label: "経費の申請",
    contents: "従業員の立替精算・支払依頼と承認",
    initial: true,
  },
  {
    key: "preapproval",
    column: "preapprovalEnabled",
    requires: "expenseRequests",
    label: "事前申請",
    contents: "購入の前の承認",
    initial: false,
  },
  {
    key: "workflow",
    column: "workflowEnabled",
    label: "稟議・届出",
    contents: "会社で決めた様式の申請と承認",
    initial: false,
  },
  {
    key: "contracts",
    column: "contractsEnabled",
    label: "契約書",
    contents: "契約の期限とファイルの管理",
    initial: false,
  },
  {
    key: "library",
    column: "libraryEnabled",
    label: "資料",
    contents: "文書・ファイルの置き場と、閲覧権限の設定",
    initial: false,
  },
  {
    key: "calendar",
    column: "calendarEnabled",
    label: "カレンダー連携",
    contents: "予定・休暇・期限をカレンダーで購読",
    initial: false,
  },
  {
    key: "paidLeave",
    column: "paidLeaveEnabled",
    label: "有給休暇",
    contents: "付与・取得・残日数・管理簿",
    initial: false,
  },
  {
    key: "attendance",
    column: "attendanceEnabled",
    label: "勤怠",
    contents: "出勤・退勤の打刻、勤務の修正と承認",
    initial: false,
  },
  {
    key: "payroll",
    column: "payrollEnabled",
    label: "給与",
    contents: "給与計算・明細の公開・年末調整・労働保険",
    initial: true,
  },
  {
    key: "books",
    column: "booksEnabled",
    label: "帳簿",
    contents: "仕訳・取込・月次確認・決算・申告",
    initial: true,
  },
  {
    key: "planning",
    requires: "books",
    column: "planningEnabled",
    label: "資金計画・予算",
    contents: "資金繰りの計画、予算と実績の差",
    initial: true,
  },
  {
    key: "chatNotifications",
    foundation: true,
    column: "chatNotificationsEnabled",
    label: "チャットへの通知",
    contents: "承認の依頼・期限・入金・処理の失敗",
    initial: false,
  },
  {
    key: "monthlyAdjustments",
    requires: "books",
    column: "monthlyAdjustmentsEnabled",
    label: "月次の決算整理",
    contents: "月次確認の減価償却・棚卸",
    initial: false,
  },
  {
    key: "externalApi",
    foundation: true,
    column: "externalApiEnabled",
    label: "外部連携",
    contents: "自社のシステムからの読み取り・登録（API）",
    initial: false,
  },
  {
    key: "ai",
    column: "aiEnabled",
    label: "AI との連携",
    contents: "ChatGPT・Claude から会社が選んだ記録を閲覧",
    initial: false,
  },
]);
type Feature = (typeof COMPANY_FEATURES)[number];
export type CompanyFeatureKey = Feature["key"];

export function featureRecord<K extends "key" | "column", V>(
  field: K,
  value: (feature: Feature) => V,
): Record<Feature[K], V> {
  return Object.fromEntries(
    COMPANY_FEATURES.map((feature) => [feature[field], value(feature)]),
  ) as Record<Feature[K], V>;
}

export const featureColumns = featureRecord("column", (): true => true);

export function requiredFeature(feature: FeatureDefinition) {
  return COMPANY_FEATURES.find(({ key }) => key === feature.requires);
}

export function availableCompanyFeatures() {
  const keys = new Set(features.flatMap((feature) => feature.keys ?? []));
  return COMPANY_FEATURES.filter((feature) => "foundation" in feature || keys.has(feature.key));
}

/**
 * What a new company starts with. A build with only some of the features was chosen for them, so
 * they are on from the first screen; the full one starts from each feature's `initial`.
 */
export function startingFeatures(): Partial<Record<Feature["column"], boolean>> {
  const available = availableCompanyFeatures();
  if (available.length === COMPANY_FEATURES.length) return {};
  return Object.fromEntries(
    available
      .filter(
        (feature) =>
          !("foundation" in feature) &&
          feature.key !== "calendar" &&
          feature.key !== "ai" &&
          (!requiredFeature(feature) || feature.key === "hours" || feature.key === "dealProfit"),
      )
      .map(({ column }) => [column, true]),
  );
}

export function enabledFeatures(company: Record<Feature["column"], boolean> | null) {
  const installed = new Set(availableCompanyFeatures());
  function enabled(feature: Feature): boolean {
    const required = requiredFeature(feature);
    return inUse(feature, company?.[feature.column], installed) && (!required || enabled(required));
  }
  return featureRecord("key", enabled);
}

export function isCompanyFeatureKey(value: unknown): value is CompanyFeatureKey {
  return COMPANY_FEATURES.some(({ key }) => key === value);
}

export async function booksEnabled(db: Db) {
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { booksEnabled: true },
  });
  return effectiveBooks(company);
}

function inUse(feature: Feature, enabled: boolean | undefined, installed: ReadonlySet<Feature>) {
  return installed.has(feature) && (enabled ?? feature.initial);
}

export function effectiveBooks(company: { booksEnabled: boolean } | null) {
  const books = COMPANY_FEATURES.find((feature) => feature.key === "books")!;
  return inUse(books, company?.booksEnabled, new Set(availableCompanyFeatures()));
}

export async function getCompanyFeatures(db: Db) {
  const today = toDbDate(todayInJapan());
  const activeEmployment = {
    isActive: true,
    OR: [{ leftOn: null }, { leftOn: { gte: today } }],
  };
  const [company, segments, employee, payrollEmployee, linkedAccounting] = await Promise.all([
    db.company.findFirst({
      orderBy: { createdAt: "asc" },
      select: { ...featureColumns, laborInsuranceNumber: true },
    }),
    activeSegments(db),
    db.employee.findFirst({
      where: { ...activeEmployment, kind: "employee" },
      select: { id: true },
    }),
    db.employee.findFirst({
      where: { ...activeEmployment, kind: "employee", payrollReady: true },
      select: { id: true },
    }),
    db.user.findFirst({
      where: {
        isActive: true,
        role: { in: ["owner", "accountant"] },
        employee: { ...activeEmployment, payrollReady: true },
      },
      select: { id: true },
    }),
  ]);
  const enabled = enabledFeatures(company);
  return {
    segments: usesSegments(segments),
    ...enabled,
    employeeSelfService: employee !== null,
    yearEndSelfService: payrollEmployee !== null || linkedAccounting !== null,
    laborRegisters: payrollEmployee !== null,
    annualLaborRenewal: Boolean(company?.laborInsuranceNumber),
  };
}

export async function newEntrySegmentOverride(db: Db): Promise<string | null> {
  const segments = await activeSegments(db);
  if (usesSegments(segments)) return null;
  return segments.find((segment) => segment.code === CORPORATE_SEGMENT_CODE)?.id ?? null;
}

export function applyNewEntrySegment<T extends Partial<Pick<JournalLineInput, "segmentId">>>(
  lines: readonly T[],
  segmentId: string | null,
) {
  return segmentId ? lines.map((line) => ({ ...line, segmentId })) : lines;
}
