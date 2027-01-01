"use server";

import {
  booksEnabled,
  runInTransaction,
  setCompanyFeature,
  proposeExternalFiscalYear,
  todayInJapan,
  SettingsError,
  bootstrapStandardData,
  createCompany,
  createFirstFiscalYear,
  ensureFiscalYears,
  createWallets,
  getCompany,
  getPrismaClient,
  postOpeningEntries,
  previewOpeningEntries,
  skipSetupStep,
  updateCompany,
  type CompanyInput,
  type OpeningInput,
  type WalletCreateInput,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { attempt, formInput } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { toOpeningPreviewView, type OpeningPreviewView } from "@/lib/opening-view";
import { stepHref, type WizardStep } from "./steps";

/*
 * Server Actions of the setup wizard. Each step saves, then moves on with a redirect, so that
 * reopening /setup resumes from the database state. Failures come back as `{ ok: false }`.
 */

const prisma = () => getPrismaClient();
const by = async () => ({ actor: await actor() });

function goTo(step: WizardStep): never {
  revalidatePath("/", "layout");
  redirect(stepHref(step));
}

/** Step 1: registers the company, or updates it when the owner came back to this step. */
export async function saveCompanyStepAction(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  const result = await attempt(async () => {
    const values = formInput<CompanyInput>(formData);
    const existing = await getCompany(prisma());
    return runInTransaction(prisma(), async (tx) => {
      const options = await by();
      const company = existing
        ? await updateCompany(tx, values, options)
        : await createCompany(tx, values, options);
      if (formData.get("books") === "external")
        await setCompanyFeature(tx, "books", false, options);
      return company;
    });
  });
  if (!result.ok) return result;
  goTo("fiscal_year");
}

export async function startWithoutBooks(form: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  const result = await attempt(() =>
    runInTransaction(prisma(), async (tx) => {
      const options = await by();
      const company = await getCompany(tx);
      if (!company || (await booksEnabled(tx)))
        throw new SettingsError("帳簿の設定を確認してください");
      const consumptionTax = form.get("consumptionTax");
      if (consumptionTax !== "general" && consumptionTax !== "exempt")
        throw new SettingsError("消費税を選んでください", { field: "consumptionTax" });
      const today = todayInJapan();
      await createFirstFiscalYear(
        tx,
        {
          ...proposeExternalFiscalYear(company, today),
          consumptionTax,
          accountingMethod: "tax_inclusive",
        },
        options,
      );
      await ensureFiscalYears(tx, today);
      await bootstrapStandardData(tx, options);
    }),
  );
  if (!result.ok) return result;
  goTo("wallets");
}

/** Step 2: creates the first fiscal year of the book. */
export async function createFirstFiscalYearAction(values: {
  endDate: string;
  carryOver?: { no: number; startDate: string };
  consumptionTax: string;
  accountingMethod: string;
}): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  if (!(await booksEnabled(prisma()))) goTo("fiscal_year");
  const result = await attempt(async () =>
    createFirstFiscalYear(
      prisma(),
      {
        endDate: values.endDate,
        carryOver: values.carryOver,
        consumptionTax: values.consumptionTax,
        accountingMethod: values.accountingMethod,
      },
      await by(),
    ),
  );
  if (!result.ok) return result;
  goTo("accounts");
}

/** Step 3: the chart template with the tax categories, rate rules and segments. */
export async function bootstrapStandardDataAction(): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  if (!(await booksEnabled(prisma()))) goTo("wallets");
  const result = await attempt(async () => bootstrapStandardData(prisma(), await by()));
  if (!result.ok) return result;
  goTo("wallets");
}

const walletRowsSchema = z.array(z.record(z.string(), z.string())).max(20);

/** Step 4: the wallets checked in the list, in one transaction. */
export async function createWalletsAction(rows: unknown): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  const result = await attempt(async () =>
    createWallets(prisma(), walletRowsSchema.parse(rows) as WalletCreateInput[], await by()),
  );
  if (!result.ok) return result;
  goTo((await booksEnabled(prisma())) ? "opening" : "complete");
}

/** 「あとで」 on Step 4 or 5 (done later from the settings or the home). */
export async function skipWalletsAction(): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  const result = await attempt(async () => skipSetupStep(prisma(), "wallets", await by()));
  if (!result.ok) return result;
  goTo((await booksEnabled(prisma())) ? "opening" : "complete");
}

export async function skipOpeningAction(): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  if (!(await booksEnabled(prisma()))) goTo("wallets");
  const result = await attempt(async () => skipSetupStep(prisma(), "opening", await by()));
  if (!result.ok) return result;
  goTo("complete");
}

/** Step 5 preview: the entries that 「登録」 would post (nothing is written). */
export async function previewOpeningAction(
  input: OpeningInput,
): Promise<ActionResult<OpeningPreviewView>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  if (!(await booksEnabled(prisma()))) goTo("wallets");
  const result = await attempt(() => previewOpeningEntries(prisma(), input));
  return result.ok ? { ok: true, data: toOpeningPreviewView(result.data) } : result;
}

/** Step 5: posts the opening entries once (kind 開始, segment 共通). */
export async function postOpeningAction(input: OpeningInput): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  if (!(await booksEnabled(prisma()))) goTo("wallets");
  const result = await attempt(async () => postOpeningEntries(prisma(), input, await by()));
  if (!result.ok) return result;
  goTo("complete");
}
