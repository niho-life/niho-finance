import { appendAuditLog, type Db } from "./audit";
import { enabledFeatures, featureColumns } from "./company-features";
import { SettingsError } from "./errors";
import { invoicePaymentMethodsSchema } from "./schemas/invoicing";
import { requireCompanyRow } from "./settings-read";
import { resolveStripeApiKey } from "./stripe-key";
import { lockSettings, runInTransaction } from "./transaction";

export const CARD_AMOUNT_ERROR = "カード決済で受けられるのは 50 円から 99,999,999 円までです";
export function cardAmountProblem(total: bigint) {
  return total < 50n || total > 99_999_999n ? CARD_AMOUNT_ERROR : null;
}

// The API process has only the database. Keys are checked on connection and by the web and jobs.
export async function invoicePaymentSettings(db: Db, api = false) {
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { ...featureColumns, invoicePaymentMethods: true },
  });
  const features = enabledFeatures(company);
  const configured = company?.invoicePaymentMethods.length
    ? company.invoicePaymentMethods
    : ["bank_transfer"];
  const visible = features.books ? configured : configured.filter((method) => method !== "card");
  const methods = invoicePaymentMethodsSchema.parse(visible.length ? visible : ["bank_transfer"]);
  const unavailable = (reason: string) => ({
    methods,
    reason,
    stripeAccountLinkId: null,
  });
  if (!features.invoicing || !features.books) return unavailable("請求と帳簿の機能が必要です");
  const links = await db.stripeAccountLink.findMany({
    where: { paymentSecretName: { not: null } },
    include: { wallet: true },
    take: 2,
  });
  const link = links[0];
  if (links.length !== 1 || !link?.paymentSecretName)
    return unavailable("Stripe の口座にカード決済の鍵を設定してください");
  if (
    !link.wallet.isActive ||
    link.wallet.kind !== "stripe" ||
    !link.lastSyncedAt ||
    (!api && !resolveStripeApiKey(link.secretName))
  )
    return unavailable("Stripe の口座を有効にして明細を同期してください");
  if (!api && !resolveStripeApiKey(link.paymentSecretName))
    return unavailable("カード決済の鍵を環境に設定してください");
  return { methods, reason: null, stripeAccountLinkId: link.id };
}

export function formPaymentMethods(invoice: {
  paymentMethods: string[];
  paymentMethod: string | null;
  cardLink: { skippedAt: Date | null } | null;
}) {
  const methods = invoice.cardLink?.skippedAt
    ? invoice.paymentMethods.filter((method) => method !== "card")
    : invoice.paymentMethods;
  if (methods.length) return invoicePaymentMethodsSchema.parse(methods);
  return invoicePaymentMethodsSchema.parse([
    !invoice.cardLink?.skippedAt && invoice.paymentMethod === "direct_debit"
      ? "direct_debit"
      : "bank_transfer",
  ]);
}

export async function resolveInvoicePaymentMethods(db: Db, selected?: string[], api = false) {
  const settings = await invoicePaymentSettings(db, api);
  const methods = invoicePaymentMethodsSchema.parse(selected ?? settings.methods);
  if (methods.includes("card") && settings.reason)
    throw new SettingsError(settings.reason, { field: "paymentMethods" });
  return methods;
}

export async function updateInvoicePaymentMethods(
  db: Db,
  methods: string[],
  options: { actor: string },
) {
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const company = await requireCompanyRow(tx);
    const paymentMethods = await resolveInvoicePaymentMethods(tx, methods);
    if (JSON.stringify(company.invoicePaymentMethods) === JSON.stringify(paymentMethods)) return;
    await tx.company.update({
      where: { id: company.id },
      data: { invoicePaymentMethods: paymentMethods },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "company.invoice_payment_methods",
      entity: "company",
      entityId: company.id,
      before: { invoicePaymentMethods: company.invoicePaymentMethods },
      after: { invoicePaymentMethods: paymentMethods },
    });
  });
}
