"use server";

import { normalizeBrandLogo } from "@/lib/branding";
import { requireBooks } from "@/lib/books-guard";
import {
  closeFiscalYearThrough,
  postOpeningBalance,
  correctOpeningBalance,
  type OpeningBalanceLine,
  createAccount,
  addStandardAccounts,
  createMemoTag,
  createNextFiscalYear,
  createPartner,
  createSegment,
  createSubAccount,
  createTaxRateRule,
  createWallet,
  ensureDefaultWallets,
  getPrismaClient,
  previewFiscalYearClose,
  previewFiscalYearPeriod,
  setAccountActive,
  saveFiscalYearInvoiceRegistration,
  savePreBookTax,
  saveLocalTax,
  saveBranding,
  DEFAULT_BRAND_COLOR,
  setMemoTagActive,
  setPartnerActive,
  setSegmentActive,
  setSubAccountActive,
  setTaxRateRuleEnabled,
  setWalletActive,
  updateAccount,
  updateCompany,
  saveElectronicBooksNotice,
  updateFiscalYear,
  updateExternalTax,
  SettingsError,
  updateFiscalYearPeriod,
  updateInvoiceBuildingName,
  updateMemoTag,
  updatePartner,
  updateSegment,
  updateSubAccount,
  updateWallet,
  type AccountSettings,
  type ClosePreview,
  summarizeOpenBookChecks,
  type CloseRange,
  type FiscalYearPeriodPreview,
  type MemoTagSettings,
  type PartnerSettings,
  type SegmentSettings,
  type TaxRateRuleCreateInput,
  type WalletUpdateInput,
} from "@niho-finance/db";
import { isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attempt, formInput, inlinePatch, parseBoolean, parseId } from "@/lib/action-result";
import type { ActionResult, RowValues } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

/*
 * Server Actions of /settings. Each one: validates with the repository's Zod schemas (inline edits
 * may only touch the row's editable fields), writes through `@niho-finance/db` (audit log included)
 * as the signed-in user (`lib/actor.ts`), refreshes the pages and returns
 * `{ ok: true } | { ok: false, error }`.
 */

const prisma = () => getPrismaClient();
const by = async () => ({ actor: await actor() });

async function write<T, R>(
  run: () => Promise<T>,
  toData: (value: T) => R,
): Promise<ActionResult<R>> {
  const result = await attempt(run);
  if (!result.ok) return result;
  // The shell shows the company and the fiscal year, and the index shows counts: refresh all.
  revalidatePath("/", "layout");
  return { ok: true, data: toData(result.data) };
}

const nothing = () => null;

// 事業所 ---------------------------------------------------------------------

export async function saveBrandingAction(form: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return write(async () => {
    const reset = form.get("reset") === "yes";
    await saveBranding(
      prisma(),
      reset
        ? { brandName: "", brandColor: DEFAULT_BRAND_COLOR, brandLogo: null }
        : {
            brandName: form.get("brandName"),
            brandColor: form.get("brandColor"),
            brandLogo: await normalizeBrandLogo(form.get("brandLogo")),
          },
      await by(),
    );
  }, nothing);
}

export async function saveExternalTax(form: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return write(async () => {
    const consumptionTax = form.get("consumptionTax");
    if (consumptionTax !== "general" && consumptionTax !== "exempt")
      throw new SettingsError("消費税を選んでください", { field: "consumptionTax" });
    await updateExternalTax(prisma(), consumptionTax, await by());
  }, nothing);
}

export async function saveCompanyAction(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return write(async () => updateCompany(prisma(), formInput(formData), await by()), nothing);
}

export async function saveLocalTaxAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  const fields = formInput(formData);
  function authority(key: string) {
    const rate = /^(\d+)(?:\.(\d))?$/.exec((fields[key + "Rate"] ?? "").trim());
    return {
      name: fields[key + "Name"],
      perCapitaAnnual: fields[key + "Annual"],
      corporateTaxRateBp: rate ? Number(rate[1] + (rate[2] ?? "0")) * 10 : undefined,
    };
  }
  return write(
    async () =>
      saveLocalTax(
        prisma(),
        {
          prefecture: authority("prefecture"),
          municipality: authority("municipality"),
        },
        await by(),
      ),
    nothing,
  );
}

export async function saveElectronicBooksNoticeAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => saveElectronicBooksNotice(prisma(), formInput(formData), await by()),
    nothing,
  );
}

export async function saveInvoiceBuildingNameAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => updateInvoiceBuildingName(prisma(), formInput(formData), await by()),
    nothing,
  );
}

// 会計期間 -------------------------------------------------------------------

export async function savePreBookTaxAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  const fields = formInput(formData);
  const years = formData
    .getAll("year")
    .filter((value) => typeof value === "string")
    .map((no) => ({
      no: Number(no),
      startDate: fields[no + "Start"],
      endDate: fields[no + "End"],
      sales: fields[no + "Sales"],
      specificSales: fields[no + "SpecificSales"],
      payroll: fields[no + "Payroll"]?.trim() || null,
    }))
    // A year left as proposed without an amount is not entered.
    .filter(
      (year) =>
        year.sales ||
        year.specificSales ||
        year.payroll ||
        `${year.startDate ?? ""}/${year.endDate ?? ""}` !== fields[year.no + "Proposed"],
    );
  const losses = formData
    .getAll("loss")
    .filter((value) => typeof value === "string")
    .map((key) => ({
      startDate: fields[key + "Start"],
      endDate: fields[key + "End"],
      amount: fields[key + "Amount"],
    }))
    .filter((loss) => loss.startDate || loss.endDate || loss.amount);
  return write(async () => savePreBookTax(prisma(), { years, losses }, await by()), nothing);
}

export async function saveFiscalYearInvoiceRegistrationAction(
  id: string,
  value: "registered" | "unregistered" | "company",
): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => saveFiscalYearInvoiceRegistration(prisma(), { id: parseId(id), value }, await by()),
    nothing,
  );
}

export async function updateFiscalYearAction(
  id: string,
  values: { consumptionTax: string; accountingMethod: string },
): Promise<ActionResult<RowValues>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      updateFiscalYear(
        prisma(),
        {
          id: parseId(id),
          consumptionTax: values.consumptionTax,
          accountingMethod: values.accountingMethod,
        },
        await by(),
      ),
    (year) => ({ consumptionTax: year.consumptionTax, accountingMethod: year.accountingMethod }),
  );
}

/** The founding date and a carried start date are edited through separate fields. */
type FiscalYearPeriodValues = {
  foundedOn?: string;
  no?: number;
  startDate?: string;
  endDate: string;
};

const periodInput = (id: string, values: FiscalYearPeriodValues) => ({
  id: parseId(id),
  ...values,
});

export async function previewFiscalYearPeriodAction(
  id: string,
  values: FiscalYearPeriodValues,
): Promise<ActionResult<FiscalYearPeriodPreview>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  return attempt(() => previewFiscalYearPeriod(prisma(), periodInput(id, values)));
}

export async function updateFiscalYearPeriodAction(
  id: string,
  values: FiscalYearPeriodValues,
): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => updateFiscalYearPeriod(prisma(), periodInput(id, values), await by()),
    nothing,
  );
}

export async function createNextFiscalYearAction(values: {
  endDate: string;
  consumptionTax: string;
  accountingMethod: string;
}): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      createNextFiscalYear(
        prisma(),
        {
          endDate: values.endDate,
          consumptionTax: values.consumptionTax,
          accountingMethod: values.accountingMethod,
        },
        await by(),
      ),
    nothing,
  );
}

// 締め (11 §7) ----------------------------------------------------------------

/** 締め日 from the sheet's select: a date, or "" for 締めない. */
const closeDateSchema = z.union([
  z.literal(""),
  z.custom<CalendarDate>((value) => isCalendarDate(value)),
]);

/** What the chosen close would affect (read only: nothing is written, no audit row). */
export async function previewFiscalYearCloseAction(
  fiscalYearId: string,
  lockedThrough: string,
): Promise<ActionResult<ClosePreview & { bookChecks?: { count: number; amount: bigint } }>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  return attempt(async () => {
    const date = closeDateSchema.parse(lockedThrough);
    const db = prisma();
    const preview = await previewFiscalYearClose(
      db,
      parseId(fiscalYearId),
      date === "" ? null : date,
    );
    if (preview.range?.direction !== "close") return preview;
    return {
      ...preview,
      bookChecks: await summarizeOpenBookChecks(db, preview.range.from, preview.range.to),
    };
  });
}

export interface ClosedFiscalYear {
  no: number;
  lockedThrough: string | null;
  range: CloseRange | null;
  affectedCount: number;
}

export async function closeFiscalYearAction(
  fiscalYearId: string,
  values: { lockedThrough: string; reason: string },
): Promise<ActionResult<ClosedFiscalYear>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      closeFiscalYearThrough(
        prisma(),
        parseId(fiscalYearId),
        { lockedThrough: values.lockedThrough, reason: values.reason },
        await by(),
      ),
    (result) => ({
      no: result.no,
      lockedThrough: result.lockedThrough,
      range: result.range,
      affectedCount: result.affectedCount,
    }),
  );
}

// 勘定科目・補助科目 ------------------------------------------------------------

const ACCOUNT_FIELDS = [
  "name",
  "group",
  "defaultTaxCategoryCode",
  "isCashLike",
  "cashflowCategory",
  "planningRole",
  // 勘定科目コードの上書き (17-financial-statements §6.4)
  "eTaxCode",
] as const;

function accountValues(account: AccountSettings): RowValues {
  return {
    name: account.name,
    group: account.group,
    defaultTaxCategoryCode: account.defaultTaxCategoryCode ?? "",
    isCashLike: account.isCashLike,
    cashflowCategory: account.cashflowCategory ?? "",
    planningRole: account.planningRole ?? "",
    eTaxCode: account.eTaxCode ?? "",
  };
}

export async function addStandardAccountsAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      addStandardAccounts(prisma(), z.array(z.string()).parse(formData.getAll("code")), await by()),
    nothing,
  );
}

export async function createAccountAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(async () => createAccount(prisma(), formInput(formData), await by()), nothing);
}

export async function updateAccountAction(
  id: string,
  patch: RowValues,
): Promise<ActionResult<RowValues>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => updateAccount(prisma(), inlinePatch(id, patch, ACCOUNT_FIELDS), await by()),
    accountValues,
  );
}

export async function setAccountActiveAction(id: string, isActive: boolean): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      setAccountActive(prisma(), { id: parseId(id), isActive: parseBoolean(isActive) }, await by()),
    nothing,
  );
}

export async function createSubAccountAction(
  accountId: string,
  formData: FormData,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      createSubAccount(
        prisma(),
        { accountId: parseId(accountId), name: formData.get("name") },
        await by(),
      ),
    nothing,
  );
}

export async function updateSubAccountAction(
  id: string,
  patch: RowValues,
): Promise<ActionResult<RowValues>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => {
      const { id: subAccountId, name } = inlinePatch(id, patch, ["name"] as const);
      return updateSubAccount(prisma(), { id: subAccountId, name }, await by());
    },
    (subAccount) => ({ name: subAccount.name }),
  );
}

export async function setSubAccountActiveAction(
  id: string,
  isActive: boolean,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      setSubAccountActive(
        prisma(),
        { id: parseId(id), isActive: parseBoolean(isActive) },
        await by(),
      ),
    nothing,
  );
}

// 税区分 ---------------------------------------------------------------------

export async function createTaxRateRuleAction(
  taxCategoryCode: string,
  formData: FormData,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      createTaxRateRule(
        prisma(),
        { ...formInput<TaxRateRuleCreateInput>(formData), taxCategoryCode },
        await by(),
      ),
    nothing,
  );
}

export async function setTaxRateRuleEnabledAction(
  id: string,
  enabled: boolean,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      setTaxRateRuleEnabled(
        prisma(),
        { id: parseId(id), enabled: parseBoolean(enabled) },
        await by(),
      ),
    nothing,
  );
}

// 口座 -----------------------------------------------------------------------

export async function createWalletAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  if (formData.get("openingBalance") || formData.get("openingBalanceDate")) await requireBooks();
  return write(async () => createWallet(prisma(), formInput(formData), await by()), nothing);
}

export async function ensureDefaultWalletsAction(): Promise<
  ActionResult<{ cashWalletId: string; ownerWalletId: string }>
> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => ensureDefaultWallets(prisma(), await by()),
    ({ cash, owner }) => ({ cashWalletId: cash.id, ownerWalletId: owner.id }),
  );
}

export async function updateWalletAction(id: string, formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  if (formData.get("openingBalance") || formData.get("openingBalanceDate")) await requireBooks();
  return write(
    async () =>
      updateWallet(
        prisma(),
        { ...formInput<WalletUpdateInput>(formData), id: parseId(id) },
        await by(),
      ),
    nothing,
  );
}

export async function setWalletActiveAction(id: string, isActive: boolean): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () =>
      setWalletActive(prisma(), { id: parseId(id), isActive: parseBoolean(isActive) }, await by()),
    nothing,
  );
}

// 取引先 ---------------------------------------------------------------------

const PARTNER_FIELDS = [
  "name",
  "nameKana",
  "kind",
  "invoiceRegistrationNumber",
  "defaultAccountId",
  "defaultSegmentId",
  "defaultTaxCategoryCode",
] as const;

function partnerValues(partner: PartnerSettings): RowValues {
  return {
    name: partner.name,
    nameKana: partner.nameKana ?? "",
    kind: partner.kind,
    invoiceRegistrationNumber: partner.invoiceRegistrationNumber ?? "",
    defaultAccountId: partner.defaultAccountId ?? "",
    defaultSegmentId: partner.defaultSegmentId ?? "",
    defaultTaxCategoryCode: partner.defaultTaxCategoryCode ?? "",
  };
}

export async function createPartnerAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(async () => createPartner(prisma(), formInput(formData), await by()), nothing);
}

export async function updatePartnerAction(
  id: string,
  patch: RowValues,
): Promise<ActionResult<RowValues>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => updatePartner(prisma(), inlinePatch(id, patch, PARTNER_FIELDS), await by()),
    partnerValues,
  );
}

export async function setPartnerActiveAction(id: string, isActive: boolean): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () =>
      setPartnerActive(prisma(), { id: parseId(id), isActive: parseBoolean(isActive) }, await by()),
    nothing,
  );
}

// セグメント・タグ ---------------------------------------------------------------

function segmentValues(segment: SegmentSettings): RowValues {
  return { code: segment.code, name: segment.name };
}

export async function createSegmentAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(async () => createSegment(prisma(), formInput(formData), await by()), nothing);
}

export async function updateSegmentAction(
  id: string,
  patch: RowValues,
): Promise<ActionResult<RowValues>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      updateSegment(prisma(), inlinePatch(id, patch, ["code", "name"] as const), await by()),
    segmentValues,
  );
}

export async function setSegmentActiveAction(id: string, isActive: boolean): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      setSegmentActive(prisma(), { id: parseId(id), isActive: parseBoolean(isActive) }, await by()),
    nothing,
  );
}

function memoTagValues(tag: MemoTagSettings): RowValues {
  return { name: tag.name };
}

export async function createMemoTagAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(async () => createMemoTag(prisma(), formInput(formData), await by()), nothing);
}

export async function updateMemoTagAction(
  id: string,
  patch: RowValues,
): Promise<ActionResult<RowValues>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(async () => {
    const { id: tagId, name } = inlinePatch(id, patch, ["name"] as const);
    return updateMemoTag(prisma(), { id: tagId, name }, await by());
  }, memoTagValues);
}

export async function setMemoTagActiveAction(id: string, isActive: boolean): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      setMemoTagActive(prisma(), { id: parseId(id), isActive: parseBoolean(isActive) }, await by()),
    nothing,
  );
}

export async function saveOpeningBalanceAction(
  rows: OpeningBalanceLine[],
  target: { no: number; startDate: string } | { entryId: string; reason: string },
): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  return write(async () => {
    const options = await by();
    return "entryId" in target
      ? correctOpeningBalance(prisma(), rows, {
          ...options,
          entryId: parseId(target.entryId),
          reason: target.reason,
        })
      : postOpeningBalance(prisma(), rows, {
          ...options,
          no: target.no,
          startDate: target.startDate,
        });
  }, nothing);
}
