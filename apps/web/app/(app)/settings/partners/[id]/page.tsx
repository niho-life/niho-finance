import { features as declarations } from "@/features";
import { OwnDetail } from "@/lib/own/detail";
import { getPartner, getPartnerDirectory } from "@niho-finance/db";
import { PARTNER_KIND_LABELS } from "@niho-finance/ledger";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { transferReturn } from "@/lib/transfer-return";
import { db, loadCompanyFeatures } from "@/lib/data";
import { requireSetupReady } from "@/lib/shell";
import { authorize } from "@/lib/authz";
import { segmentName } from "../../../reports/_lib/format";
import { PartnerDirectoryFields } from "../directory-fields";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] font-bold text-muted">{label}</dt>
      <dd className="truncate text-[14px]">{children}</dd>
    </div>
  );
}

/**
 * 取引先の詳細 (14-reports §15.5): the partner's settings (read-only; edited in the list) and the
 * year containing today: 収益 ・ 費用 ・ 未入金 ・ 未払, each leading to 集計 or the general ledger.
 */
export default async function PartnerDetailPage({
  params,
  searchParams,
}: PageProps<"/settings/partners/[id]">) {
  await authorize("accountant", { registerFirstOwner: false });
  await requireSetupReady();
  const { id } = await params;
  const prisma = await db();
  const { from } = await searchParams;
  const back = transferReturn(from);
  const [partner, directory] = await Promise.all([
    getPartner(prisma, id),
    getPartnerDirectory(prisma, id),
  ]);
  if (!partner || !directory) notFound();
  if (directory.mergedIntoId) redirect(`/settings/partners/${directory.mergedIntoId}`);
  const features = await loadCompanyFeatures();
  const [details, account, tax, segments] = await Promise.all([
    features.books
      ? declarations
          .find((feature) => feature.partnerBookDetails)
          ?.partnerBookDetails?.({ id, aliases: directory.aliases })
      : null,
    partner.defaultAccountId
      ? prisma.account.findUnique({ where: { id: partner.defaultAccountId } })
      : null,
    partner.defaultTaxCategoryCode
      ? prisma.taxCategory.findUnique({ where: { code: partner.defaultTaxCategoryCode } })
      : null,
    features.segments && partner.defaultSegmentId ? prisma.segment.findMany() : [],
  ]);
  const { books } = features;
  const Contracts = declarations.find((feature) => feature.PartnerContracts)?.PartnerContracts;
  return (
    <>
      <PageHeader
        title={partner.name}
        meta={`${PARTNER_KIND_LABELS[partner.kind]}${partner.isActive ? "" : " · 無効"}`}
        back={
          back ? { href: back, label: "支払" } : { href: "/settings/partners", label: "取引先" }
        }
        actions={
          books ? (
            <ButtonLink href={`/entries?partner=${partner.id}`} variant="secondary" size="sm">
              仕訳を見る
            </ButtonLink>
          ) : undefined
        }
      />

      <PartnerDirectoryFields id={id} data={directory} back={back} />
      {details?.before}
      <section aria-labelledby="partner-settings" className="mb-6">
        <h2 id="partner-settings" className="sr-only">
          取引先の設定
        </h2>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
          <Field label="区分">{PARTNER_KIND_LABELS[partner.kind]}</Field>
          <Field label="カナ">{partner.nameKana ?? "—"}</Field>
          <Field label="登録番号">
            <span className="num">{partner.invoiceRegistrationNumber ?? "—"}</span>
          </Field>
          <Field label="既定の科目">{account ? `${account.code} ${account.name}` : "—"}</Field>
          {features.segments ? (
            <Field label="既定のセグメント">
              {partner.defaultSegmentId ? segmentName(segments, partner.defaultSegmentId) : "—"}
            </Field>
          ) : null}
          <Field label="既定の税区分">{tax?.name ?? "—"}</Field>
        </dl>
        <p className="mt-2 text-[12px] text-muted">
          <Link href="/settings/partners" className="mx-0.5 underline underline-offset-4">
            一覧で編集する
          </Link>
        </p>
      </section>

      {Contracts ? (
        <div className="mb-6">
          <Contracts partnerId={id} />
        </div>
      ) : null}
      {details?.after}
      <OwnDetail on="partner" id={id} />
    </>
  );
}
