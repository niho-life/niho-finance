import {
  countCheckablePartners,
  listAccountOptions,
  getPartnerDirectory,
  listPartnerRegistrations,
  listPartnerBankLabels,
  listPartnerDuplicates,
  listPartners,
  listSegmentOptions,
  listTaxCategoryOptions,
  registrationStatusLabel,
} from "@niho-finance/db";
import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { ntaStatus } from "@/lib/reader/config";
import { PartnersTable, type RegistrationCell } from "./partners-table";
import { RegistryCheckButton } from "./registry-check-button";
import { PartnerDirectoryMenu, PartnerDuplicates } from "./directory-list-tools";
import { authorize } from "@/lib/authz";

export const metadata: Metadata = { title: "取引先" };

/** `2026/11/01`: the JST day of a lookup. */
function checkedDay(at: Date): string {
  return formatDateTime(at).slice(0, 10);
}

/** 設定 › 取引先: search, edit in the list, add at the end (10 §4.6). */
export default async function PartnersPage({ searchParams }: PageProps<"/settings/partners">) {
  await authorize("accountant", { registerFirstOwner: false });
  const { q, inactive, partner: selection, section } = await searchParams;
  const showInactive = inactive === "1";
  const query = typeof q === "string" ? q.trim() : "";
  const prisma = await db();
  const partners = await listPartners(prisma, { query });
  const duplicates = await listPartnerDuplicates(prisma);
  const selected =
    typeof selection === "string" ? partners.find((item) => item.id === selection) : undefined;
  const [directory, banks] = await Promise.all([
    selected ? getPartnerDirectory(prisma, selected.id) : null,
    listPartnerBankLabels(
      prisma,
      partners.map(({ id }) => id),
    ),
  ]);
  const listQuery = new URLSearchParams();
  if (query) listQuery.set("q", query);
  if (showInactive) listQuery.set("inactive", "1");
  const listHref = listQuery.size ? `/settings/partners?${listQuery}` : "/settings/partners";
  const accounts = await listAccountOptions(prisma);
  const segments = await listSegmentOptions(prisma);
  const { segments: showSegments } = await loadCompanyFeatures();
  const taxOptions = await listTaxCategoryOptions(prisma);
  // 照合 (20-reader §10.3): the stored lookups, and 照合する while the application ID is set.
  const nta = ntaStatus();
  const views = await listPartnerRegistrations(prisma);
  const registrations = new Map<string, RegistrationCell>();
  let lastCheckedAt: Date | null = null;
  for (const [id, view] of views) {
    registrations.set(id, {
      label: registrationStatusLabel(view),
      checkedOn: view.checkedAt ? checkedDay(view.checkedAt) : null,
    });
    if (view.checkedAt && (lastCheckedAt === null || view.checkedAt > lastCheckedAt)) {
      lastCheckedAt = view.checkedAt;
    }
  }
  const checkable = nta.enabled ? await countCheckablePartners(prisma) : 0;
  return (
    <>
      <PageHeader
        title="取引先"
        back={{ href: "/settings", label: "設定" }}
        actions={
          <PartnerDirectoryMenu
            initialImport={section === "import"}
            query={query}
            showInactive={showInactive}
          />
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <details open={Boolean(query)} className="w-full max-w-md text-sm">
          <summary className="cursor-pointer text-muted">取引先を探す</summary>
          <Form
            key={query}
            action="/settings/partners"
            className="mt-2 flex w-full gap-2"
            role="search"
          >
            {showInactive ? <input type="hidden" name="inactive" value="1" /> : null}
            <label className="min-w-0 flex-1">
              <span className="sr-only">取引先を探す</span>
              <input
                name="q"
                type="search"
                defaultValue={query}
                placeholder="名前・カナ・登録番号"
                className="control"
              />
            </label>
            <Button type="submit">検索</Button>
          </Form>
        </details>
        {checkable > 0 ? (
          <RegistryCheckButton
            count={checkable}
            lastChecked={lastCheckedAt ? checkedDay(lastCheckedAt) : null}
          />
        ) : null}
      </div>
      {query ? (
        <p className="mb-3 text-[13px] text-muted">
          「{query}」の結果 {partners.filter((partner) => showInactive || partner.isActive).length}{" "}
          件
          <Link
            href={showInactive ? "/settings/partners?inactive=1" : "/settings/partners"}
            className="hit-target ml-3 inline-block font-bold underline underline-offset-4"
          >
            検索語を消す
          </Link>
        </p>
      ) : null}
      <PartnerDuplicates pairs={duplicates} />
      <PartnersTable
        key={query}
        searching={Boolean(query)}
        partners={partners}
        bankPartners={new Map(banks)}
        opened={selected && directory ? { partner: selected, directory } : null}
        listHref={listHref}
        accounts={accounts}
        segments={segments}
        showSegments={showSegments}
        taxOptions={taxOptions}
        registrations={registrations}
        ntaEnabled={nta.enabled}
        showInactive={showInactive}
      />
    </>
  );
}
