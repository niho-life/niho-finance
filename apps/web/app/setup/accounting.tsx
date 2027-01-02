import { loadFeatureRows } from "@/app/(app)/settings/features/rows";
import { FeatureList } from "@/app/(app)/settings/features/feature-list";
import { currentUser } from "@/lib/authz";
import { features } from "@/features";
import { navigation, workforce } from "@/features/destinations";
import { NextLink } from "./next-link";
import { ExternalTaxForm } from "@/components/settings/external-tax-form";
import {
  getCompany,
  todayInJapan,
  listAccounts,
  listFiscalYears,
  listSegmentOptions,
  listWallets,
  type PrismaClient,
  type SetupProgress,
} from "@niho-finance/db";
import {
  isFoundingYear,
  proposeFiscalYear,
  findTemplateAccount,
  WALLET_DEFAULT_ACCOUNT_CODES,
  WALLET_KIND_LABELS,
} from "@niho-finance/ledger";
import { CompanyStep } from "./company-step";
import { ButtonLink } from "@/components/ui/button";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";

import { SetupProgressBar } from "./_components/progress";
import { WalletsStep } from "./_components/wallets-step";
import { startWithoutBooks } from "./actions";
import { type WizardStep } from "./steps";

const HEADINGS: Record<WizardStep, { title: string; lead: string }> = {
  company: {
    title: "会社情報",
    lead: "会社の基本情報を登録します。法人番号とインボイス登録番号はあとからでも入れられます。",
  },
  fiscal_year: {
    title: "会計期間",
    lead: "帳簿を始める期を選びます。",
  },
  accounts: {
    title: "勘定科目",
    lead: "標準の勘定科目で帳簿を作ります。科目はあとから追加・無効にできます。",
  },
  wallets: {
    title: "口座",
    lead: "お金が出入りする口座を登録します。口座ごとに勘定科目と補助科目が決まります。",
  },
  opening: {
    title: "開始仕訳",
    lead: "設立時の資本金の払込と、設立・開業の費用を登録します。",
  },
  complete: {
    title: "初期設定が終わりました",
    lead: "試算表で、登録した開始仕訳の貸借が一致していることを確かめてください。",
  },
};

/**
 * The setup wizard (10 §3): `/setup` opens the first step that is not done, `/setup?step=…` a
 * step that can be reached. Progress is derived from the database, so the wizard resumes.
 */
export async function AccountingSetup({
  step,
  showBalance,
  handover,
  progress,
  prisma,
}: {
  step: WizardStep;
  showBalance?: boolean;
  handover?: boolean;
  progress: SetupProgress;
  prisma: PrismaClient;
}) {
  const BookContent = features.find((feature) => feature.bookSetup)?.bookSetup?.Content;
  const first = progress.done.fiscal_year ? (await listFiscalYears(prisma))[0] : undefined;
  const company =
    first || (progress.booksOff && step === "fiscal_year") ? await getCompany(prisma) : null;
  const moving = !!first && !!company && !isFoundingYear(first, company.foundedOn);
  const exemptDefault =
    company &&
    !company.invoiceRegistrationNumber &&
    proposeFiscalYear(company.foundedOn, company.fiscalYearEndMonth, todayInJapan()).no === 1;
  const heading =
    progress.booksOff && step === "complete"
      ? { ...HEADINGS.complete, lead: "" }
      : progress.booksOff && step === "fiscal_year"
        ? { title: "消費税", lead: "" }
        : progress.booksOff && step === "wallets"
          ? { title: "口座", lead: "" }
          : step === "opening" && moving
            ? { title: "開始残高", lead: "" }
            : HEADINGS[step];
  return (
    <>
      <SetupProgressBar current={step} progress={progress} moving={moving} />
      <section className="rounded-card border border-border bg-surface px-5 py-6 md:px-7">
        <h1 className={`text-[20px] font-extrabold ${heading.lead ? "" : "mb-4"}`}>
          {heading.title}
        </h1>
        {heading.lead && (
          <p className="mt-1 mb-6 text-[14px] text-muted">
            {moving ? heading.lead.replace("開始仕訳", "開始残高") : heading.lead}
          </p>
        )}
        {progress.booksOff && step === "fiscal_year" ? (
          (await prisma.fiscalYear.count()) ? (
            <NextLink step="wallets" />
          ) : (
            <ExternalTaxForm action={startWithoutBooks} defaultExempt={!!exemptDefault} />
          )
        ) : progress.booksOff && step === "complete" ? (
          await doneWithoutBooks(prisma)
        ) : step === "company" ? (
          <CompanyStep prisma={prisma} />
        ) : step === "wallets" ? (
          <WalletsStepContent
            handover={handover}
            prisma={prisma}
            moving={moving}
            booksOff={!!progress.booksOff}
          />
        ) : BookContent ? (
          <BookContent
            showBalance={showBalance}
            step={step}
            prisma={prisma}
            progress={progress}
            moving={moving}
          />
        ) : null}
      </section>
    </>
  );
}

async function WalletsStepContent({
  prisma,
  moving,
  booksOff,
  handover,
}: {
  prisma: PrismaClient;
  moving: boolean;
  booksOff: boolean;
  handover?: boolean;
}) {
  const wallets = await listWallets(prisma);
  if (wallets.length > 0) {
    const columns = {
      columns: booksOff ? "minmax(0,1fr) 100px" : "minmax(0,1.2fr) 100px minmax(0,1.2fr)",
      mobileColumns: "minmax(0,1fr) auto",
    };
    return (
      <>
        <Table label="口座">
          <TableHead {...columns}>
            <Th>名前</Th>
            <Th>種類</Th>
            {booksOff ? null : <Th>紐づく科目・補助科目</Th>}
          </TableHead>
          {wallets.map((wallet) => (
            <TableRow key={wallet.id} {...columns} muted={!wallet.isActive}>
              <Td className="font-bold">{wallet.name}</Td>
              <Td>{WALLET_KIND_LABELS[wallet.kind]}</Td>
              {!booksOff ? (
                <Td sm="full" className="text-muted">
                  {wallet.accountCode} {wallet.accountName}
                  {wallet.subAccountName ? ` / ${wallet.subAccountName}` : ""}
                </Td>
              ) : null}
            </TableRow>
          ))}
        </Table>
        <p className="mt-4 text-[13px] text-muted">
          登録済みです。口座の追加・変更は 設定 › 口座 で行います。
        </p>
        {handover ? (
          <ButtonLink href={navigation.books.handover}>次へ</ButtonLink>
        ) : (
          <NextLink step={booksOff ? "complete" : "opening"} />
        )}
      </>
    );
  }
  const accounts = await listAccounts(prisma);
  const accountNames: Record<string, string> = {};
  for (const code of Object.values(WALLET_DEFAULT_ACCOUNT_CODES)) {
    const account = code ? accounts.find((item) => item.code === code) : undefined;
    if (code && account) accountNames[code] = account.name;
    if (code && code === WALLET_DEFAULT_ACCOUNT_CODES.stripe && !account) {
      accountNames[code] = findTemplateAccount(code)!.name;
    }
  }
  return (
    <WalletsStep
      handover={handover}
      booksOff={booksOff}
      segments={await listSegmentOptions(prisma)}
      accountNames={accountNames}
      moving={moving}
    />
  );
}

async function doneWithoutBooks(prisma: PrismaClient) {
  const [rows, user] = await Promise.all([loadFeatureRows(prisma), currentUser()]);
  const enabled = (key: string) =>
    rows.some((row) => row.key === key && row.enabled && !row.blockedBy);
  const next = enabled("invoicing")
    ? { href: navigation.invoicing.newInvoice, label: "請求書を作る" }
    : enabled("attendance") || enabled("payroll")
      ? { href: `${workforce.employees}?add=1`, label: "従業員を登録する" }
      : { href: "/", label: "ホームを開く" };
  return (
    <>
      <h2 className="mb-2 text-[13px] font-bold text-muted">使う機能</h2>
      <FeatureList
        features={rows}
        canEdit={user.state !== "unregistered" && user.role === "owner"}
      />
      <div className="mt-6 flex flex-wrap gap-3">
        <ButtonLink href={next.href} variant="primary">
          {next.label}
        </ButtonLink>
        {next.href !== "/" && (
          <ButtonLink href="/" variant="secondary">
            ホームを開く
          </ButtonLink>
        )}
      </div>
    </>
  );
}
