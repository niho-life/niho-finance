import { NextLink } from "./next-link";
import {
  getCompany,
  todayInJapan,
  loadOpeningBalance,
  listAccounts,
  listFiscalYears,
  listTaxCategoryOptions,
  listWallets,
  loadOpeningEntries,
  loadTrialBalance,
  previewOpeningEntries,
  proposeFirstFiscalYear,
  type PrismaClient,
  type SetupProgress,
} from "@niho-finance/db";
import {
  ACCOUNT_KIND_LABELS,
  proposeFiscalYear,
  ACCOUNTING_METHOD_LABELS,
  INITIAL_CHART_TEMPLATE,
  CONSUMPTION_TAX_METHOD_LABELS,
  STANDARD_SEGMENTS,
  STANDARD_TAX_RATE_RULES,
  TAX_CATEGORIES,
} from "@niho-finance/ledger";
import Link from "next/link";
import { redirect } from "next/navigation";
import { FeatureList } from "@/app/(app)/settings/features/feature-list";
import { loadFeatureRows } from "@/app/(app)/settings/features/rows";
import { ActionButton } from "@/components/settings/action-button";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { attempt } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { currentUser } from "@/lib/authz";

import { formatPeriod, formatYenDisplay } from "@/lib/format";

import { toOpeningPreviewView, type OpeningPreviewView } from "@/lib/opening-view";
import { ChartPreview } from "./_components/chart-preview";
import { FiscalYearStep } from "./_components/fiscal-year-step";
import { OpeningBalanceTable } from "./_components/opening-balance-table";
import { OpeningStep } from "./_components/opening-step";
import { OpeningEntriesTable } from "./_components/opening-table";
import { bootstrapStandardDataAction, skipOpeningAction, handoverOpeningAction } from "./actions";
import { stepHref, type WizardStep } from "./steps";

export async function BookSetupContent({
  step,
  prisma,
  progress,
  moving,
  showBalance,
}: {
  step: WizardStep;
  prisma: PrismaClient;
  progress: SetupProgress;
  moving: boolean;
  showBalance?: boolean;
}) {
  if (moving && step === "opening") {
    const view = await loadOpeningBalance(prisma);
    if (!view.entryId && !showBalance)
      return (
        <div className="flex flex-wrap gap-3">
          <ActionButton action={handoverOpeningAction} label="ファイルから引き継ぐ" />
          <ButtonLink href={`${stepHref("opening")}&balance=1`} variant="secondary">
            開始残高を入力する
          </ButtonLink>
        </div>
      );
    return (
      <div className="mt-4">
        <OpeningBalanceTable view={view} />
        {progress.done.opening ? (
          <NextLink step="complete" />
        ) : (
          <div className="mt-3">
            <ActionButton action={skipOpeningAction} label="あとで" variant="secondary" />
          </div>
        )}
      </div>
    );
  }
  switch (step) {
    case "fiscal_year":
      return <FiscalYearStepContent prisma={prisma} />;
    case "accounts":
      return <AccountsStep prisma={prisma} done={progress.done.accounts} />;
    case "opening":
      return <OpeningStepContent prisma={prisma} />;
    case "complete":
      return <DoneStep prisma={prisma} moving={moving} />;
    case "company":
    case "wallets":
      return null;
  }
}
async function FiscalYearStepContent({ prisma }: { prisma: PrismaClient }) {
  const company = await getCompany(prisma);
  if (!company) redirect(stepHref("company"));
  const [first] = await listFiscalYears(prisma);
  if (first) {
    return (
      <>
        <dl className="grid gap-4 md:grid-cols-3">
          <div>
            <dt className="text-[12px] font-bold text-muted">第 {first.no} 期</dt>
            <dd className="num mt-1 font-bold">{formatPeriod(first.startDate, first.endDate)}</dd>
          </div>
          <div>
            <dt className="text-[12px] font-bold text-muted">消費税の区分</dt>
            <dd className="mt-1 font-bold">
              {CONSUMPTION_TAX_METHOD_LABELS[first.consumptionTax]}
            </dd>
          </div>
          <div>
            <dt className="text-[12px] font-bold text-muted">経理方式</dt>
            <dd className="mt-1 font-bold">{ACCOUNTING_METHOD_LABELS[first.accountingMethod]}</dd>
          </div>
        </dl>
        <p className="mt-4 text-[13px] text-muted">
          作成済みです。期間・消費税の区分・経理方式は 設定 › 会計期間 で変えられます。
        </p>
        <NextLink step="accounts" />
      </>
    );
  }
  return (
    <FiscalYearStep
      startDate={company.foundedOn}
      proposedEndDate={proposeFirstFiscalYear(company).endDate}
      proposal={proposeFiscalYear(company.foundedOn, company.fiscalYearEndMonth, todayInJapan())}
      hasRegistration={Boolean(company.invoiceRegistrationNumber)}
      fiscalYearEndMonth={company.fiscalYearEndMonth}
    />
  );
}

async function AccountsStep({ prisma, done }: { prisma: PrismaClient; done: boolean }) {
  if (done) {
    const accounts = (await listAccounts(prisma)).filter((account) => account.isActive);
    return (
      <>
        <ChartPreview accounts={accounts} />
        <p className="mt-4 text-[13px] text-muted">
          作成済みです（{accounts.length} 科目）。追加・名前の変更・無効化は 設定 › 勘定科目
          で行います。
        </p>
        <NextLink step="wallets" />
      </>
    );
  }
  return (
    <>
      <ChartPreview accounts={INITIAL_CHART_TEMPLATE} />
      <p className="mt-4 text-[13px] text-muted">
        {INITIAL_CHART_TEMPLATE.length} 科目と、税区分 {TAX_CATEGORIES.length}・税率規則{" "}
        {STANDARD_TAX_RATE_RULES.length}・セグメント {STANDARD_SEGMENTS.length}（
        {STANDARD_SEGMENTS.map((segment) => segment.name).join("・")}
        ）を作ります。すでにあるものはそのままです。
      </p>
      <div className="mt-6 flex justify-end">
        <ActionButton
          action={bootstrapStandardDataAction}
          label="この内容で作成"
          pendingLabel="作成中…"
        />
      </div>
    </>
  );
}

async function OpeningStepContent({ prisma }: { prisma: PrismaClient }) {
  const registered = await loadOpeningEntries(prisma);
  if (registered.entries.length > 0) {
    return (
      <>
        <OpeningEntriesTable preview={toOpeningPreviewView(registered)} />
        <p className="mt-4 text-[13px] text-muted">
          登録済みです。登録した仕訳は書き換えられません。直すときは{" "}
          <Link href="/entries" className="font-bold text-text underline underline-offset-4">
            取引
          </Link>{" "}
          で仕訳を開き、訂正（反対仕訳と新しい仕訳）で行います。
        </p>
        <NextLink step="complete" />
      </>
    );
  }

  const company = await getCompany(prisma);
  if (!company) redirect(stepHref("company"));
  const wallets = (await listWallets(prisma)).filter((wallet) => wallet.isActive);
  const deposits = wallets.filter((wallet) => wallet.accountIsCashLike);
  const deposit = deposits.find((wallet) => wallet.kind === "bank") ?? deposits[0];
  if (!deposit) {
    return (
      <EmptyState
        title="資本金の入金先になる口座がありません"
        action={
          <>
            <ButtonLink href={stepHref("wallets")} variant="primary">
              口座を登録
            </ButtonLink>
            <ActionButton action={skipOpeningAction} label="あとで" variant="secondary" />
          </>
        }
      />
    );
  }

  const option = (wallet: (typeof wallets)[number]) => ({
    value: wallet.id,
    label: `${wallet.name}（${wallet.accountName}）`,
  });
  const owner = wallets.find((wallet) => wallet.kind === "owner");
  const payerOptions = [
    ...(owner ? [] : [{ value: "", label: "役員立替（役員借入金）" }]),
    ...wallets.map(option),
  ];
  const initial = await attempt(() =>
    previewOpeningEntries(prisma, {
      capital: { date: company.foundedOn, amount: "50000", walletId: deposit.id },
      formationCosts: [],
      startupCosts: [],
    }),
  );
  const initialPreview: ActionResult<OpeningPreviewView> = initial.ok
    ? { ok: true, data: toOpeningPreviewView(initial.data) }
    : initial;
  return (
    <OpeningStep
      foundedOn={company.foundedOn}
      wallets={deposits.map(option)}
      payerOptions={payerOptions}
      taxOptions={await listTaxCategoryOptions(prisma, { directions: ["purchase", "none"] })}
      defaultCapitalWalletId={deposit.id}
      defaultPayerWalletId={owner?.id ?? ""}
      initialPreview={initialPreview}
    />
  );
}

async function DoneStep({ prisma, moving }: { prisma: PrismaClient; moving: boolean }) {
  const [first] = await listFiscalYears(prisma);
  if (!first) redirect(stepHref("fiscal_year"));
  const [tb, features, user] = await Promise.all([
    loadTrialBalance(prisma, first.id),
    loadFeatureRows(prisma),
    currentUser(),
  ]);
  const names = new Map((await listAccounts(prisma)).map((account) => [account.id, account]));
  const { totals } = tb;
  const balanced = totals.assets === totals.liabilities + totals.equity + totals.netIncome;
  const tiles = [
    { label: "資産", value: totals.assets },
    { label: "負債", value: totals.liabilities },
    { label: "純資産", value: totals.equity },
    { label: "当期純利益", value: totals.netIncome },
  ];
  const rows = tb.rows.filter((row) => row.balance !== 0n);
  const columns = { columns: "56px minmax(0,1fr) 72px 120px", mobileColumns: "minmax(0,1fr) auto" };
  return (
    <>
      <section aria-labelledby="setup-features" className="mb-6">
        <h2 id="setup-features" className="mb-2 text-[13px] font-bold text-muted">
          使う機能
        </h2>
        <FeatureList
          features={features}
          canEdit={user.state !== "unregistered" && user.role === "owner"}
        />
      </section>
      <h2 className="mb-2 text-[13px] font-bold text-muted">
        試算表 · 第 {first.no} 期 {formatPeriod(first.startDate, first.endDate)}
      </h2>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {tiles.map((tile) => (
          <div key={tile.label} className="rounded-[10px] border border-border px-3.5 py-3">
            <dt className="text-[12px] text-muted">{tile.label}</dt>
            <dd className="num mt-0.5 text-[20px] font-extrabold">
              {formatYenDisplay(tile.value)}
            </dd>
          </div>
        ))}
      </dl>
      <p className={`mt-3 text-[13px] font-bold ${balanced ? "text-primary-ink" : "text-danger"}`}>
        {balanced
          ? "資産 = 負債 + 純資産 + 当期純利益 で一致しています"
          : `資産と負債・純資産が一致しません。${moving ? "開始残高" : "開始仕訳"}を確かめてください`}
      </p>
      {rows.length > 0 ? (
        <div className="mt-4">
          <Table label="科目ごとの残高">
            <TableHead {...columns}>
              <Th>コード</Th>
              <Th>科目</Th>
              <Th>区分</Th>
              <Th align="right">残高（円）</Th>
            </TableHead>
            {rows.map((row) => (
              <TableRow key={row.accountId} {...columns}>
                <Td sm="hide" className="num text-muted">
                  {row.code}
                </Td>
                <Td>{names.get(row.accountId)?.name ?? row.code}</Td>
                <Td sm="hide" className="text-muted">
                  {ACCOUNT_KIND_LABELS[row.kind]}
                </Td>
                <Td align="right" className="font-bold">
                  {formatYenDisplay(row.balance)}
                </Td>
              </TableRow>
            ))}
          </Table>
        </div>
      ) : (
        <p className="mt-4 text-[13px] text-muted">
          まだ仕訳がありません。{moving ? "開始残高" : "開始仕訳"}
          はホームの「はじめの手順」から登録できます。
        </p>
      )}
      <div className="mt-6 flex justify-end">
        <ButtonLink href="/" variant="primary">
          ホームへ
        </ButtonLink>
      </div>
    </>
  );
}
