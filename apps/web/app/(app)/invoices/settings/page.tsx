import {
  getDefaultExpenseApprover,
  getDocumentApprovalTypes,
  getInvoiceSettings,
  invoicePageSetting,
  customerReplyTo,
  lastCustomerMailReturn,
  invoicePaymentSettings,
  loadBillingSettings,
  listDocumentPresets,
} from "@niho-finance/db";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { SettingsNavigation } from "@/components/settings/settings-form";
import { PageHeader } from "@/components/ui/page-header";
import { db, loadCompanyFeatures } from "@/lib/data";
import { StripeSettingsLink } from "../_components/stripe-settings-link";
import { currentUser } from "@/lib/authz";
import { InvoicePageForm } from "./invoice-page-form";
import { PaymentMethodsForm } from "./payment-methods-form";
import { ReplyToForm } from "./reply-to-form";
import { formatDateTime, formatDate } from "@/lib/format";
import { BillingSettingsForm } from "./billing-settings-form";
import { BankAccountForm } from "../_components/bank-account-form";
import { InvoiceSealForm } from "../_components/invoice-seal-form";

import { DocumentApprovalSettings } from "./approval-form";
import { DocumentPresetsForm } from "./document-presets-form";

export const metadata: Metadata = { title: "書類" };

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-[12px] font-bold text-muted">{label}</dt>
      <dd className="num min-w-0 break-words">{children}</dd>
    </>
  );
}

/**
 * 請求の設定 (18 §10): company details, the building name printed below the address, and 振込先.
 */
export default async function InvoiceSettingsPage() {
  const prisma = await db();
  const [settings, presets, approvalTypes, defaultApprover, billing] = await Promise.all([
    getInvoiceSettings(prisma),
    listDocumentPresets(prisma),
    getDocumentApprovalTypes(prisma),
    getDefaultExpenseApprover(prisma),
    loadBillingSettings(prisma),
  ]);
  const [payment, { books }, pageEnabled, user] = await Promise.all([
    invoicePaymentSettings(prisma),
    loadCompanyFeatures(),
    invoicePageSetting(prisma),
    currentUser(),
  ]);
  const [replyTo, lastReturn] = await Promise.all([
    customerReplyTo(prisma),
    lastCustomerMailReturn(prisma),
  ]);
  const issuer = settings.issuer;
  return (
    <>
      <PageHeader title="書類" back={{ href: "/settings", label: "設定" }} />
      <SettingsNavigation>
        <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-2">
          <Link
            href="/invoices/settings/items"
            className="flex min-h-11 items-center justify-between rounded-card border border-border bg-surface px-4 py-3 font-bold hover:bg-surface-2 md:col-span-2"
          >
            品目 <span aria-hidden="true">›</span>
          </Link>
          <section
            aria-labelledby="issuer"
            className="rounded-card border border-border bg-surface p-4"
          >
            <div className="mb-3 flex flex-wrap items-baseline gap-x-3">
              <h2 id="issuer" className="text-[15px] font-extrabold">
                発行者
              </h2>
              <Link
                href="/settings/company"
                className="hit-target inline-block text-[13px] font-bold text-muted underline underline-offset-4 hover:text-text"
              >
                設定 › 会社情報 で変更
              </Link>
            </div>
            {issuer ? (
              <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-4 gap-y-2 border-t border-border pt-3 text-[14px] md:grid-cols-[120px_minmax(0,1fr)]">
                <Item label="商号">{issuer.name}</Item>
                <Item label="住所">{issuer.address ?? "—"}</Item>
                <Item label="建物名・部署名">{issuer.buildingName ?? "—"}</Item>
                <Item label="代表者">{issuer.representative ?? "—"}</Item>
                <Item label="登録番号">
                  {issuer.invoiceRegistrationNumber ?? "なし（区分記載請求書として発行します）"}
                </Item>
                <Item label="登録日">{formatDate(issuer.invoiceRegisteredOn)}</Item>
              </dl>
            ) : (
              <p className="text-[13px] text-muted">
                会社情報がまだ登録されていません。設定 › 会社情報 で登録してください
              </p>
            )}
          </section>
          {issuer ? (
            <section
              aria-labelledby="artwork"
              className="rounded-card border border-border bg-surface p-4"
            >
              <h2 id="artwork" className="font-bold">
                ロゴと電子印鑑
              </h2>
              <div className="grid gap-3 lg:grid-cols-2">
                <InvoiceSealForm initial={issuer.logoImage} logo />
                <InvoiceSealForm initial={issuer.sealImage} />
              </div>
            </section>
          ) : null}
          <BillingSettingsForm initial={billing} />
          <section
            aria-labelledby="bank-account"
            className="rounded-card border border-border bg-surface p-4"
          >
            <h2 id="bank-account" className="mb-3 font-bold">
              振込先
            </h2>
            <BankAccountForm initial={settings.bankAccount} />
          </section>
          <section
            aria-labelledby="payment-methods"
            className="min-w-0 rounded-card border border-border bg-surface p-4"
          >
            <h2 id="payment-methods" className="mb-3 font-bold">
              お支払い方法
            </h2>
            <PaymentMethodsForm
              methods={payment.methods}
              cardAvailable={!payment.reason}
              books={books}
            />
            {books && !payment.reason ? <p className="text-sm">カード決済 · 使えます</p> : null}
            {books && payment.reason ? <StripeSettingsLink /> : null}
          </section>
          {pageEnabled !== null ? (
            <InvoicePageForm
              enabled={pageEnabled}
              canEdit={user.state !== "unregistered" && user.role === "owner"}
            />
          ) : null}
          <DocumentPresetsForm area="note" presets={presets} />
          <section className="min-w-0 space-y-3 rounded-card border border-border bg-surface p-4">
            <h2 className="font-bold">メール</h2>
            <ReplyToForm initial={replyTo} />
            <dl className="space-y-2 text-sm">
              <dt className="font-bold">自動転送の条件</dt>
              <dd className="select-all break-words">from:(mailer-daemon OR postmaster)</dd>
              <dt className="font-bold">最後に受けた日時</dt>
              <dd>{lastReturn ? formatDateTime(lastReturn) : "—"}</dd>
            </dl>
          </section>
          <DocumentPresetsForm area="mail" presets={presets} pageUrl={pageEnabled === true} />
          <DocumentApprovalSettings
            selected={approvalTypes}
            approver={defaultApprover?.name ?? null}
          />
        </div>
      </SettingsNavigation>
    </>
  );
}
