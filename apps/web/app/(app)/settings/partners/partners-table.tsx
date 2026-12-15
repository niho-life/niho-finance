"use client";

import type { PartnerSettings, SelectOption } from "@niho-finance/db";
import { PARTNER_KIND_LABELS, PARTNER_KINDS } from "@niho-finance/ledger";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  activeToggledMessage,
  InactiveToggle,
  SaveStatus,
  SelectCell,
  TextCell,
  useRowSave,
} from "@/components/settings/inline";
import { ActiveToggleButton, OpenButton, SheetField } from "@/components/settings/row-parts";
import { Sheet } from "@/components/ui/sheet";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { setPartnerActiveAction, updatePartnerAction } from "../actions";

const COLUMNS = {
  columns:
    "minmax(140px,1.3fr) minmax(110px,1fr) 92px 150px 160px 150px 110px 150px 100px 96px minmax(64px,120px)",
  mobileColumns: "minmax(0,1fr) minmax(0,1fr)",
};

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
  if (!partner.invoiceRegistrationNumber) return <span className="text-muted">—</span>;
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

function PartnerRow({
  partner,
  options,
  registration,
  onOpen,
}: {
  partner: PartnerSettings;
  options: Options;
  registration: RegistrationCell | undefined;
  onOpen: () => void;
}) {
  const row = useRowSave((patch) => updatePartnerAction(partner.id, patch));
  const cell = cells(partner, options, row);
  return (
    <TableRow {...COLUMNS} muted={!partner.isActive}>
      <Td>{cell.name}</Td>
      <Td sm="hide">{cell.nameKana}</Td>
      <Td>{cell.kind}</Td>
      <Td>{cell.invoiceRegistrationNumber}</Td>
      <Td sm="hide">
        <RegistrationStatus partner={partner} registration={registration} />
      </Td>
      <Td sm="hide">{cell.defaultAccountId}</Td>
      <Td sm="hide">{cell.defaultSegmentId}</Td>
      <Td sm="hide">{cell.defaultTaxCategoryCode}</Td>
      <Td sm="hide">
        {partner.isIndividual === null ? "—" : partner.isIndividual ? "個人" : "法人"}
      </Td>
      <Td sm="hide">{cell.active}</Td>
      <Td className="flex items-center justify-end gap-1">
        <span className="md:hidden">
          <OpenButton label={`${partner.name} のすべての項目`} onClick={onOpen}>
            開く
          </OpenButton>
        </span>
        <Link
          href={`/settings/partners/${partner.id}`}
          aria-label={`${partner.name} の詳細`}
          className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[13px] font-bold whitespace-nowrap text-muted hover:bg-black/5 hover:text-text"
        >
          詳細
          <span aria-hidden="true">›</span>
        </Link>
      </Td>
      <SaveStatus status={row.status} />
    </TableRow>
  );
}

/** Phones show 名前・区分・登録番号; the sheet has every column. */
function PartnerSheet({
  partner,
  options,
  registration,
  onClose,
}: {
  partner: PartnerSettings;
  options: Options;
  registration: RegistrationCell | undefined;
  onClose: () => void;
}) {
  const row = useRowSave((patch) => updatePartnerAction(partner.id, patch));
  const cell = cells(partner, options, row);
  return (
    <Sheet
      open
      onClose={onClose}
      title={partner.name}
      description={PARTNER_KIND_LABELS[partner.kind]}
    >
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
      <SheetField label="既定のセグメント">{cell.defaultSegmentId}</SheetField>
      <SheetField label="既定の税区分">{cell.defaultTaxCategoryCode}</SheetField>
      <SheetField label="状態">
        <span className="flex items-center gap-2">
          {partner.isActive ? "有効" : "無効"}
          {cell.active}
        </span>
      </SheetField>
    </Sheet>
  );
}

export function PartnersTable({
  partners,
  accounts,
  segments,
  taxOptions,
  registrations,
  ntaEnabled = false,
  showInactive = false,
}: {
  partners: PartnerSettings[];
  showInactive?: boolean;
  /** 照合 by partner ID. */
  registrations?: ReadonlyMap<string, RegistrationCell>;
  /** The application ID is set: the numbers are looked up at the publication. */
  ntaEnabled?: boolean;
} & Options) {
  const router = useRouter();
  const [openId, setOpenId] = useState<string | null>(null);
  const options: Options = { accounts, segments, taxOptions };
  const shown = partners.filter((partner) => partner.isActive || showInactive);
  const inactiveCount = partners.filter((partner) => !partner.isActive).length;
  const opened = partners.find((partner) => partner.id === openId);

  return (
    <>
      <Table label="取引先" minWidth={1400}>
        <TableHead {...COLUMNS}>
          <Th>名前</Th>
          <Th sm="hide">カナ</Th>
          <Th>区分</Th>
          <Th>登録番号</Th>
          <Th sm="hide">照合</Th>
          <Th sm="hide">既定の科目</Th>
          <Th sm="hide">既定のセグメント</Th>
          <Th sm="hide">既定の税区分</Th>
          <Th sm="hide">法人・個人</Th>
          <Th sm="hide">状態</Th>
          <Th />
        </TableHead>
        {shown.length === 0 ? (
          <p className="px-4 py-5 text-[14px] text-muted">
            取引先はまだありません。「取引先を追加」から名前と区分を登録します。
          </p>
        ) : null}
        {shown.map((partner) => (
          <PartnerRow
            key={partner.id}
            partner={partner}
            options={options}
            registration={registrations?.get(partner.id)}
            onOpen={() => setOpenId(partner.id)}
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
          : "登録番号は形式と検査用数字を確かめます。国税庁の公表サイトとの照合は、アプリケーション ID を設定すると使えます"}
      </p>
      {opened ? (
        <PartnerSheet
          key={opened.id}
          partner={opened}
          options={options}
          registration={registrations?.get(opened.id)}
          onClose={() => setOpenId(null)}
        />
      ) : null}
    </>
  );
}
