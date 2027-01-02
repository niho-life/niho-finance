"use client";

import type { PartnerSettings, SelectOption } from "@niho-finance/db";
import { PARTNER_KIND_LABELS, PARTNER_KINDS } from "@niho-finance/ledger";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  activeToggledMessage,
  InactiveToggle,
  SaveStatus,
  SelectCell,
  TextCell,
  useRowSave,
} from "@/components/settings/inline";
import { ActiveToggleButton, SheetField } from "@/components/settings/row-parts";
import { Sheet } from "@/components/ui/sheet";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { PartnerDirectoryFields } from "./directory-fields";
import type { getPartnerDirectory } from "@niho-finance/db";
import { setPartnerActiveAction, updatePartnerAction } from "../shared-actions";

const COLUMNS = {
  columns: "minmax(0,2fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1fr)",
  mobileColumns: "minmax(0,1fr) minmax(0,1fr)",
};
type Directory = NonNullable<Awaited<ReturnType<typeof getPartnerDirectory>>>;

const KIND_OPTIONS = PARTNER_KINDS.map((kind) => ({
  value: kind,
  label: PARTNER_KIND_LABELS[kind],
}));

/** 照合 of a partner (20-reader §10.3), worded on the server. */
export interface RegistrationCell {
  /** 「登録あり（2023/10/01〜）」「未登録」「登録終了（2025/03/31）」「未照合」 */
  label: string;
  /** The day of the last lookup, `2026/11/01`. */
  checkedOn: string | null;
}

/** 照合: the label and the day it was looked up; 「—」 without a registration number. */
function RegistrationStatus({
  partner,
  registration,
}: {
  partner: PartnerSettings;
  registration: RegistrationCell | undefined;
}) {
  if (!partner.invoiceRegistrationNumber) return <span className="text-muted">なし</span>;
  return (
    <span className="flex min-w-0 flex-col leading-snug">
      <span className="text-[13px] break-words">{registration?.label ?? "未照合"}</span>
      {registration?.checkedOn ? (
        <span className="num text-[11px] text-muted">{registration.checkedOn}</span>
      ) : null}
    </span>
  );
}

interface Options {
  accounts: readonly SelectOption[];
  segments: readonly SelectOption[];
  taxOptions: readonly SelectOption[];
}

const none = (options: readonly SelectOption[]) => [{ value: "", label: "なし" }, ...options];

type Save = ReturnType<typeof useRowSave>;

/** The cells of a partner, shared by the row (PC) and the sheet (phones). */
function cells(partner: PartnerSettings, options: Options, row: Save) {
  return {
    name: (
      <TextCell
        label={`${partner.name} の名前`}
        value={partner.name}
        maxLength={200}
        onCommit={(value) => row.commit("name", value)}
      />
    ),
    nameKana: (
      <TextCell
        label={`${partner.name} のカナ`}
        value={partner.nameKana ?? ""}
        maxLength={200}
        onCommit={(value) => row.commit("nameKana", value)}
      />
    ),
    kind: (
      <SelectCell
        label={`${partner.name} の区分`}
        value={partner.kind}
        options={KIND_OPTIONS}
        onCommit={(value) => row.commit("kind", value)}
      />
    ),
    invoiceRegistrationNumber: (
      <TextCell
        label={`${partner.name} の登録番号`}
        value={partner.invoiceRegistrationNumber ?? ""}
        placeholder="T と 13 桁"
        maxLength={20}
        onCommit={(value) => row.commit("invoiceRegistrationNumber", value)}
      />
    ),
    defaultAccountId: (
      <SelectCell
        label={`${partner.name} の既定の科目`}
        value={partner.defaultAccountId ?? ""}
        options={none(options.accounts)}
        onCommit={(value) => row.commit("defaultAccountId", value)}
      />
    ),
    defaultSegmentId: (
      <SelectCell
        label={`${partner.name} の既定のセグメント`}
        value={partner.defaultSegmentId ?? ""}
        options={none(options.segments)}
        onCommit={(value) => row.commit("defaultSegmentId", value)}
      />
    ),
    defaultTaxCategoryCode: (
      <SelectCell
        label={`${partner.name} の既定の税区分`}
        value={partner.defaultTaxCategoryCode ?? ""}
        options={none(options.taxOptions)}
        onCommit={(value) => row.commit("defaultTaxCategoryCode", value)}
      />
    ),
    active: (
      <ActiveToggleButton
        isActive={partner.isActive}
        disabled={row.pending}
        onToggle={() =>
          row.run(
            () => setPartnerActiveAction(partner.id, !partner.isActive),
            activeToggledMessage(partner.name, partner.isActive),
          )
        }
      />
    ),
  };
}

function PartnerSheet({
  partner,
  options,
  registration,
  showSegments,
  directory,
  onClose,
}: {
  partner: PartnerSettings;
  options: Options;
  registration: RegistrationCell | undefined;
  showSegments: boolean;
  directory: Directory;
  onClose: () => void;
}) {
  const [closing, setClosing] = useState(false);
  const row = useRowSave((patch) => updatePartnerAction(partner.id, patch));
  const cell = cells(partner, options, row);
  return (
    <Sheet
      open
      onClose={() => setClosing(true)}
      title={partner.name}
      description={[
        partner.isIndividual === null ? "未確認" : partner.isIndividual ? "個人" : "法人",
        PARTNER_KIND_LABELS[partner.kind],
        registration?.label,
      ]
        .filter(Boolean)
        .join(" · ")}
    >
      <PartnerDirectoryFields
        id={partner.id}
        data={directory}
        closing={closing}
        close={onClose}
        cancelClose={() => setClosing(false)}
      />
      <Link
        href={`/settings/partners/${partner.id}`}
        className="mb-4 block text-sm underline underline-offset-4"
      >
        取引先の利用状況を見る
      </Link>
      <details className="border-t border-border pt-3">
        <summary className="mb-3 cursor-pointer text-sm font-bold">基本情報と記帳の既定</summary>
        <div className="mb-2 flex justify-end">
          <span className="max-w-[70%]">
            <SaveStatus asCell={false} status={row.status} />
          </span>
        </div>
        <SheetField label="名前">{cell.name}</SheetField>
        <SheetField label="カナ">{cell.nameKana}</SheetField>
        <SheetField label="区分">{cell.kind}</SheetField>
        <SheetField label="登録番号">{cell.invoiceRegistrationNumber}</SheetField>
        <SheetField label="照合">
          <RegistrationStatus partner={partner} registration={registration} />
        </SheetField>
        <SheetField label="既定の科目">{cell.defaultAccountId}</SheetField>
        {showSegments ? (
          <SheetField label="既定のセグメント">{cell.defaultSegmentId}</SheetField>
        ) : null}
        <SheetField label="既定の税区分">{cell.defaultTaxCategoryCode}</SheetField>
        <SheetField label="状態">
          <span className="flex items-center gap-2">
            {partner.isActive ? "有効" : "無効"}
            {cell.active}
          </span>
        </SheetField>
      </details>
    </Sheet>
  );
}

function PartnerListRow({
  partner,
  href,
  bank,
  registration,
}: {
  partner: PartnerSettings;
  href: string;
  bank: string | undefined;
  registration: RegistrationCell | undefined;
}) {
  const row = useRowSave((patch) => updatePartnerAction(partner.id, patch));
  return (
    <TableRow
      {...COLUMNS}
      muted={!partner.isActive}
      className="relative hover:bg-surface-2 focus-within:bg-surface-2"
    >
      <div role="cell" className="flex min-w-0 flex-wrap items-center gap-x-2 break-words">
        <Link
          href={href}
          scroll={false}
          className="font-semibold underline-offset-4 after:absolute after:inset-0 hover:underline"
        >
          {partner.name}
        </Link>
        <details className="relative z-[1] w-fit max-w-full text-xs text-muted open:basis-full">
          <summary
            className="list-none cursor-pointer rounded px-1.5 py-1 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-primary"
            aria-label={`${partner.name} の名前を直す`}
            title="名前を直す"
          >
            <span aria-hidden="true">✎</span>
          </summary>
          <TextCell
            key={partner.name}
            label={`${partner.name} の名前`}
            value={partner.name}
            maxLength={200}
            onCommit={(value) => row.commit("name", value)}
          />
          <SaveStatus asCell={false} status={row.status} />
        </details>
      </div>
      <Td label="法人・個人">
        {partner.isIndividual === null ? "未確認" : partner.isIndividual ? "個人" : "法人"}
      </Td>
      <Td>
        <RegistrationStatus partner={partner} registration={registration} />
      </Td>
      <Td label="振込先" className="num">
        {bank ?? <span className="text-muted">未登録</span>}
      </Td>
    </TableRow>
  );
}

export function PartnersTable({
  searching = false,
  partners,
  accounts,
  segments,
  taxOptions,
  registrations,
  showSegments,
  bankPartners,
  opened,
  listHref,
  ntaEnabled = false,
  showInactive = false,
}: {
  searching?: boolean;
  partners: PartnerSettings[];
  bankPartners: ReadonlyMap<string, string>;
  opened: { partner: PartnerSettings; directory: Directory } | null;
  listHref: string;
  showInactive?: boolean;
  /** 照合 by partner ID. */
  registrations?: ReadonlyMap<string, RegistrationCell>;
  showSegments: boolean;
  /** The application ID is set: the numbers are looked up at the publication. */
  ntaEnabled?: boolean;
} & Options) {
  const router = useRouter();
  const options: Options = { accounts, segments, taxOptions };
  const shown = partners.filter((partner) => partner.isActive || showInactive);
  const inactiveCount = partners.filter((partner) => !partner.isActive).length;
  const openHref = (id: string) =>
    `${listHref}${listHref.includes("?") ? "&" : "?"}partner=${encodeURIComponent(id)}`;

  return (
    <>
      <Table label="取引先">
        <TableHead {...COLUMNS}>
          <Th>名前</Th>
          <Th>法人・個人</Th>
          <Th>登録番号</Th>
          <Th>振込先</Th>
        </TableHead>
        {shown.length === 0 ? (
          <p className="px-4 py-5 text-sm text-muted">
            {searching ? "条件に合う取引先がありません" : "取引先はまだありません"}
          </p>
        ) : null}
        {shown.map((partner) => (
          <PartnerListRow
            key={partner.id}
            partner={partner}
            href={openHref(partner.id)}
            bank={bankPartners.get(partner.id)}
            registration={registrations?.get(partner.id)}
          />
        ))}
      </Table>
      <InactiveToggle
        count={inactiveCount}
        open={showInactive}
        onToggle={() => {
          const url = new URL(window.location.href);
          if (showInactive) url.searchParams.delete("inactive");
          else url.searchParams.set("inactive", "1");
          router.replace(url.pathname + url.search, { scroll: false });
        }}
      />
      <p className="mt-2 text-[12px] text-muted">
        {ntaEnabled
          ? "登録番号は形式と検査用数字を確かめ、国税庁の公表サイトで照合します（毎月 1 日に再照合）"
          : "登録番号の形式確認 · 公表サイトとの照合 未設定"}
      </p>
      {opened ? (
        <PartnerSheet
          key={opened.partner.id}
          partner={opened.partner}
          directory={opened.directory}
          options={options}
          registration={registrations?.get(opened.partner.id)}
          showSegments={showSegments}
          onClose={() => router.replace(listHref, { scroll: false })}
        />
      ) : null}
    </>
  );
}
