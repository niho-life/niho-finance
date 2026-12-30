"use client";

import {
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type FormEvent,
} from "react";
import { useRouter } from "next/navigation";
import {
  distanceAmount,
  expenseNeedsRegistration,
  parseTenths,
  tenthsText,
  expenseLineDetails,
  invoiceRegistrationNumberProblem,
  normalizeInvoiceRegistrationNumber,
} from "@niho-finance/ledger";
import type { ExpenseDistance, ExpenseReportLine, ExpenseTransport } from "@niho-finance/db";
import { InfoButton } from "@/components/ui/info-button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { preparePhoto } from "@/lib/documents/prepare-photo";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { formatDate } from "@/lib/format";
import {
  PreapprovalReminder,
  PreapprovalSummary,
  type PreapprovalReference,
} from "../preapprovals/reference";
import { ApplicationCloseGuard } from "./application-sheet";
import {
  expenseReportAction,
  saveExpenseReportAction,
  uploadExpenseReceiptAction,
} from "./actions";

type EditorLine = Omit<ExpenseReportLine, "spentOn"> & {
  spentOn: string;
  key: number;
  receipt?: File;
};

export function missingExpenseEvidenceCount(
  lines: readonly { documentId?: string | null; receipt?: File; distance?: unknown }[],
) {
  return lines.filter((item) => !item.documentId && !item.receipt && !item.distance).length;
}

interface Kind {
  id: string;
  name: string;
  description: string | null;
  available: boolean;
  transportDefault?: boolean;
  unitPriceTenths: number | null;
  taxRate: NonNullable<ExpenseReportLine["taxRate"]>;
  exception?: string | null;
}

function needsRegistration(type: Kind, line: Pick<EditorLine, "transport" | "amount" | "taxRate">) {
  return (
    !type.unitPriceTenths &&
    expenseNeedsRegistration({
      taxRate: line.taxRate ?? type.taxRate,
      exception: line.transport ? "public_transport" : type.exception,
      amount: /^\d+$/.test(line.amount) ? BigInt(line.amount) : 0n,
    })
  );
}

const EMPTY_TRANSPORT: ExpenseTransport = {
  departure: "",
  arrival: "",
  direction: "round_trip",
  purpose: "",
  oneWayFare: "",
};

const yen = (amount: bigint) => amount.toLocaleString("ja-JP");

function fareText(transport: ExpenseTransport): string {
  if (!/^[1-9][0-9]{0,8}$/.test(transport.oneWayFare)) return "";
  return (
    BigInt(transport.oneWayFare) * (transport.direction === "round_trip" ? 2n : 1n)
  ).toString();
}

export function ReportEditor({
  today,
  types,
  report,
  copy,
  postingTaxes = [],
  claimants,
  claimantId,
  recent = [],
  preferredItemId,
  sheet = false,
  approvalContext,
  source = null,
  threshold = null,
  allowSubmit = !report,
  showAccountingFields = false,
  closedPeriods = [],
}: {
  today: string;
  types: Kind[];
  copy?: { title: string; lines: ExpenseReportLine[] } | null;
  postingTaxes?: {
    selected?: { name: string } | undefined;
    options: { code: string; name: string }[];
  }[];
  report?: { id: string; title: string; comment: string | null; lines: ExpenseReportLine[] };
  claimants?: { id: string; name: string }[];
  claimantId?: string;
  recent?: ExpenseTransport[];
  preferredItemId?: string;
  sheet?: boolean;
  approvalContext?: string | undefined;
  source?: PreapprovalReference | null;
  threshold?: bigint | null;
  allowSubmit?: boolean;
  showAccountingFields?: boolean;
  closedPeriods?: { from: string; through: string }[];
}) {
  const router = useRouter();
  const toast = useToast();
  const prefix = useId();
  const seq = useRef((report ?? copy)?.lines.length ?? 0);
  const [savedId, setSavedId] = useState(report?.id);
  const [lines, setLines] = useState<EditorLine[]>(() =>
    ((report ?? copy)?.lines ?? []).map((line, key) => {
      const price = types.find((type) => type.id === line.itemId)?.unitPriceTenths;
      if (!allowSubmit || !line.distance || !price) return { ...line, key };
      // Saving a draft uses the current price, so show the amount it will become.
      const distance = { ...line.distance, unitPriceTenths: price };
      return { ...line, key, distance, amount: distanceAmount(distance).toString() };
    }),
  );
  const firstKind =
    types.find((type) => type.available && type.id === preferredItemId) ??
    types.find((type) => type.available && !type.transportDefault) ??
    types.find((type) => type.available);
  const [line, setLine] = useState<EditorLine | null>(() =>
    !report && !copy && firstKind ? newLine(seq.current, firstKind, source) : null,
  );
  const [dirty, setDirty] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [confirmLineClose, setConfirmLineClose] = useState(false);
  const [lineChanged, setLineChanged] = useState(false);
  const uploaded = useRef(new WeakMap<File, string>());
  const lastKind = useRef(firstKind?.id);
  const [lineError, setLineError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, startTransition] = useTransition();
  const kind = line ? types.find((type) => type.id === line.itemId) : undefined;
  const closedMonths = [
    ...new Set(
      lines
        .filter((row) =>
          closedPeriods.some(
            (period) => row.spentOn >= period.from && row.spentOn <= period.through,
          ),
        )
        .map((row) => row.spentOn.slice(0, 7)),
    ),
  ];
  const total = lines.reduce((sum, row) => sum + BigInt(row.amount), 0n);
  const closeGuard = useContext(ApplicationCloseGuard);
  const hasLineInput =
    line && (lineChanged || line.description || line.amount || line.receipt || line.documentId);
  const visibleLines = line && hasLineInput ? withLine(line) : lines;
  const visibleAmount = visibleLines.reduce(
    (sum, item) => sum + (/^\d+$/.test(item.amount) ? BigInt(item.amount) : 0n),
    0n,
  );
  const missingEvidence = missingExpenseEvidenceCount(visibleLines);
  const summary = `明細 ${visibleLines.length} 件 · ${yen(visibleAmount)} 円`;
  useEffect(() => {
    closeGuard?.({ summary: dirty ? summary : null, saving });
    return () => closeGuard?.({ summary: null, saving: false });
  }, [closeGuard, dirty, saving, summary]);

  function openLine(item: EditorLine) {
    const type = types.find((row) => row.id === item.itemId);
    if (!allowSubmit || !type || !!type.unitPriceTenths === !!item.distance) return item;
    // The company changed how this kind is calculated after the line was written.
    const { distance } = newLine(item.key, type, null);
    return { ...item, distance, amount: "" };
  }

  function newLine(key: number, type: Kind, suggested: PreapprovalReference | null): EditorLine {
    const transport = type.transportDefault ? EMPTY_TRANSPORT : undefined;
    return {
      key,
      taxRate: type.taxRate,
      ...(needsRegistration(type, { transport, amount: "" })
        ? { registration: "unknown" as const }
        : {}),
      ...(type.unitPriceTenths
        ? {
            distance: {
              departure: "",
              arrival: "",
              direction: "one_way",
              distanceTenths: "",
              unitPriceTenths: type.unitPriceTenths,
            },
          }
        : {}),
      itemId: type.id,
      spentOn: today,
      description: suggested?.title ?? "",
      amount:
        suggested && !type.transportDefault && !type.unitPriceTenths
          ? String(suggested.estimatedAmount)
          : "",
      ...(transport ? { transport } : {}),
    };
  }

  function startLine() {
    const type = types.find((item) => item.id === lastKind.current && item.available) ?? firstKind;
    if (!type) return;
    seq.current += 1;
    setLineError(null);
    setLineChanged(false);
    setLine(newLine(seq.current, type, null));
  }

  function lineErrorFor(item: EditorLine) {
    const available = types.some((type) => type.available && type.id === item.itemId);
    if (
      !available ||
      !item.spentOn ||
      !/^[1-9][0-9]{0,8}$/.test(item.amount) ||
      !item.description.trim()
    ) {
      return item.transport
        ? "利用区間、目的、運賃を確認してください"
        : "利用日、内容、金額を確認してください";
    }
    if (item.registrationNumber?.trim()) {
      const number = normalizeInvoiceRegistrationNumber(item.registrationNumber);
      const problem = number && invoiceRegistrationNumberProblem(number);
      if (problem) return problem;
    }
    const route = item.transport ?? item.distance;
    if (route && (!route.departure.trim() || !route.arrival.trim())) {
      return "利用区間を確認してください";
    }
    return null;
  }

  function withLine(current: EditorLine) {
    return lines.some((row) => row.key === current.key)
      ? lines.map((row) => (row.key === current.key ? current : row))
      : [...lines, current];
  }

  function update(patch: Partial<EditorLine>) {
    setDirty(true);
    setLineChanged(true);
    setLine((current) => current && { ...current, ...patch });
  }

  function updateTransport(transport: ExpenseTransport) {
    update({ transport, amount: fareText(transport), description: transport.purpose });
  }

  function updateDistance(distance: ExpenseDistance) {
    const amount = distance.distanceTenths ? distanceAmount(distance).toString() : "";
    update({ distance, amount });
  }

  function splitRate() {
    if (!line || withLine(line).length >= 30) return;
    setLines(withLine(line));
    seq.current += 1;
    setLine({ ...line, key: seq.current, amount: "", taxRate: "8", taxOverride: undefined });
    setLineChanged(true);
    setDirty(true);
    setLineError(null);
  }

  function addLine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!line) return;
    const problem = lineErrorFor(line);
    if (problem) {
      setLineError(problem);
      return;
    }
    lastKind.current = line.itemId;
    setDirty(true);
    setLines(withLine(line));
    setLine(null);
    setLineChanged(false);
    setLineError(null);
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const submitting = allowSubmit && submitter?.getAttribute("value") === "submit";
    const inProgress = hasLineInput;
    let nextLines = lines;
    if (line && inProgress) {
      const problem = lineErrorFor(line);
      if (problem) {
        setLineError(problem);
        return;
      }
      nextLines = withLine(line);
    }
    if (submitting && nextLines.length === 0) {
      setError("明細を入れてください");
      return;
    }
    if (savedId) form.set("id", savedId);
    const enteredTitle = form.get("title");
    if (typeof enteredTitle !== "string" || !enteredTitle.trim()) {
      const first = nextLines[0];
      const title =
        nextLines.length > 1
          ? `立替精算 ${nextLines.length} 件`
          : first?.description || "立替精算の下書き";
      form.set("title", title);
    }
    if (source && !report && !savedId) form.set("preapprovalId", source.id);
    setError(null);
    startTransition(async () => {
      const payload: ExpenseReportLine[] = [];
      for (const { receipt, key: _key, ...item } of nextLines) {
        if (receipt) {
          let id = uploaded.current.get(receipt);
          if (!id) {
            const attachment = new FormData();
            attachment.set("file", await preparePhoto(receipt));
            const saved = await uploadExpenseReceiptAction(attachment).catch(() => null);
            if (!saved?.ok) {
              setError(saved?.error ?? "写真を送れませんでした。もう一度試してください");
              return;
            }
            id = saved.data;
            uploaded.current.set(receipt, id);
          }
          item.documentId = id;
        }
        payload.push(item as ExpenseReportLine);
      }
      form.set("lines", JSON.stringify(payload));
      const result = await saveExpenseReportAction(form);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const id = result.data;
      setSavedId(id);
      setDirty(false);
      if (submitting) {
        const approval = await expenseReportAction(id, "submit", "");
        if (!approval.ok) {
          setError(`${approval.error}。下書きに保存しました。`);
          return;
        }
        if (approval.data.status === "pending")
          toast("申請しました", {
            action: {
              label: "取り消す",
              run: () => {
                void expenseReportAction(id, "withdraw", "", approval.data.revision).then(
                  (undone) => {
                    toast(
                      undone.ok ? "申請を取り消しました。下書きに戻しました" : undone.error,
                      undone.ok ? undefined : { tone: "error" },
                    );
                    router.refresh();
                  },
                );
              },
            },
          });
        else toast("承認を省略して支払待ちにしました");
      } else {
        toast(report ? "立替精算を保存しました" : "下書きに保存しました");
      }
      if (sheet) router.replace("/me/expenses");
      else if (!report) router.push(`/me/expenses/${id}`);
      router.refresh();
    });
  }

  const actions = (
    <>
      {allowSubmit ? (
        <Button
          type="submit"
          form={prefix}
          value="draft"
          className={sheet ? "mr-auto" : ""}
          disabled={saving}
        >
          下書きに保存
        </Button>
      ) : null}
      <Button
        type="submit"
        form={prefix}
        value={allowSubmit ? "submit" : "draft"}
        variant="primary"
        disabled={saving}
      >
        {allowSubmit ? "申請する" : "保存"}
      </Button>
    </>
  );

  const body = (
    <div className="space-y-4" onChange={() => setDirty(true)}>
      {closedMonths.length ? (
        <p role="status" className="rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn">
          {closedMonths.join("、")} は締めています。経理に締めを戻すか、別の扱いを相談してください。
        </p>
      ) : null}
      <form id={prefix} onSubmit={save} className="space-y-3">
        {claimants?.length ? (
          <FormField label="立替えた人" htmlFor={`${prefix}-claimant`}>
            <Select id={`${prefix}-claimant`} name="claimantId" defaultValue={claimantId}>
              {claimants.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          </FormField>
        ) : null}
      </form>
      <div className="divide-y divide-border border-y border-border">
        {lines.length ? (
          lines.map((item) => (
            <div
              key={item.key}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-0.5 py-2.5 text-sm min-[460px]:grid-cols-[5.5rem_minmax(0,1fr)_auto]"
            >
              <p className="col-span-2 self-center text-xs text-muted min-[460px]:col-span-1">
                {formatDate(item.spentOn)}
              </p>
              <div className="min-w-0 break-words">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-auto min-h-6 max-w-full justify-start whitespace-normal px-0 text-left"
                  onClick={() => {
                    setLine(openLine(item));
                    setLineError(null);
                  }}
                  disabled={line !== null || saving}
                >
                  {types.find((type) => type.id === item.itemId)?.name ??
                    item.itemName ??
                    item.description}
                </Button>
                <p className="text-xs text-muted">
                  {item.transport
                    ? `${item.transport.departure} → ${item.transport.arrival} · ${item.transport.purpose}`
                    : item.description}
                </p>
                <p className="break-words text-xs text-muted">{expenseLineDetails(item)}</p>
                {item.receipt || item.documentId ? (
                  <p className="text-xs text-muted">証憑あり</p>
                ) : null}
              </div>
              <div className="text-right">
                <span className="num">{yen(BigInt(item.amount))} 円</span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="ml-1 min-h-6"
                  aria-label={`${types.find((type) => type.id === item.itemId)?.name ?? item.itemName ?? item.description} ${yen(BigInt(item.amount))} 円を外す`}
                  disabled={line !== null || saving}
                  onClick={() => {
                    setDirty(true);
                    setLines((rows) => rows.filter((row) => row.key !== item.key));
                  }}
                >
                  外す
                </Button>
              </div>
            </div>
          ))
        ) : (
          <p className="py-3 text-sm text-muted">明細がありません</p>
        )}
      </div>
      <p className="text-sm font-semibold" aria-live="polite">
        {lines.length} 件 · 合計 {yen(total)} 円
      </p>
      {allowSubmit && missingEvidence > 0 ? (
        <p role="status" className="rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn">
          証憑がない明細 {missingEvidence} 件を含みます
        </p>
      ) : null}
      {line ? (
        <form onSubmit={addLine} className="space-y-3 border-t border-border pt-4">
          <FormField
            label="証憑（写真または PDF）"
            htmlFor={`${prefix}-receipt`}
            help={line.receipt?.name ?? (line.documentId ? "保存済みの証憑があります" : undefined)}
          >
            <input
              id={`${prefix}-receipt`}
              className="block max-w-full text-sm"
              type="file"
              accept="image/*,application/pdf"
              onChange={(event) => {
                const receipt = event.target.files?.[0];
                if (receipt) update({ receipt });
              }}
            />
          </FormField>
          <FormField
            label="経費の種類"
            info={
              <InfoButton label="経費の種類">
                3 万円未満の電車・バスは、区間と目的を入力すると領収書なしで申請できます。
              </InfoButton>
            }
            htmlFor={`${prefix}-kind`}
            required
            help={kind?.description ?? undefined}
          >
            <Select
              id={`${prefix}-kind`}
              required
              value={line.itemId}
              onChange={(e) => {
                const next = types.find((type) => type.id === e.target.value);
                if (!next) return;
                const initial = newLine(line.key, next, null);
                const transport = next.transportDefault
                  ? (line.transport ?? EMPTY_TRANSPORT)
                  : undefined;
                update({
                  itemId: e.target.value,
                  distance: initial.distance,
                  taxRate: next.taxRate,
                  registration: initial.registration && (line.registration ?? "unknown"),
                  registrationNumber: initial.registration && line.registrationNumber,
                  taxOverride: undefined,
                  transport,
                  amount: transport
                    ? fareText(transport)
                    : initial.distance || line.distance
                      ? ""
                      : line.amount,
                  ...(transport ? { description: transport.purpose } : {}),
                });
              }}
            >
              {types
                .filter((type) => type.available || type.id === line.itemId)
                .map((type) => (
                  <option key={type.id} value={type.id} disabled={!type.available}>
                    {type.name}
                  </option>
                ))}
            </Select>
          </FormField>
          <FormField label="利用日" htmlFor={`${prefix}-date`} required>
            <Input
              id={`${prefix}-date`}
              type="date"
              value={line.spentOn}
              onChange={(e) => update({ spentOn: e.target.value, taxOverride: undefined })}
              required
            />
          </FormField>
          {line.transport ? (
            <TransportFields
              field={prefix}
              line={line.transport}
              recent={recent}
              amount={line.amount}
              change={updateTransport}
            />
          ) : (
            <>
              <FormField label="内容" htmlFor={`${prefix}-detail`} required>
                <Input
                  id={`${prefix}-detail`}
                  maxLength={60}
                  value={line.description}
                  onChange={(e) => update({ description: e.target.value })}
                  required
                />
              </FormField>
              {line.distance ? (
                <TransportFields
                  field={prefix}
                  line={line.distance}
                  amount={line.amount}
                  recent={[]}
                  change={updateDistance}
                />
              ) : (
                <FormField label="金額（円）" htmlFor={`${prefix}-amount`} required>
                  <Input
                    id={`${prefix}-amount`}
                    inputMode="numeric"
                    pattern="[1-9][0-9]*"
                    maxLength={9}
                    value={line.amount}
                    onChange={(e) => update({ amount: e.target.value })}
                    required
                  />
                </FormField>
              )}
            </>
          )}
          {kind?.taxRate !== "none" && !line.transport && !line.distance ? (
            <FormField label="税率" htmlFor={prefix + "-rate"}>
              <Select
                id={prefix + "-rate"}
                value={line.taxRate ?? kind?.taxRate}
                onChange={(event) =>
                  update({
                    taxRate: event.target.value === "8" ? "8" : "10",
                    taxOverride: undefined,
                  })
                }
              >
                <option value="10">10%</option>
                <option value="8">8%（軽減）</option>
              </Select>
            </FormField>
          ) : null}
          {kind && needsRegistration(kind, line) ? (
            <FormField label="登録番号" htmlFor={prefix + "-registration"}>
              <Select
                id={prefix + "-registration"}
                value={line.registration ?? "unknown"}
                onChange={(event) => {
                  const value = event.target.value;
                  update({
                    registration:
                      value === "registered" ? "registered" : value === "none" ? "none" : "unknown",
                    registrationNumber: null,
                    taxOverride: undefined,
                  });
                }}
              >
                <option value="unknown">不明</option>
                <option value="registered">あり</option>
                <option value="none">なし</option>
              </Select>
            </FormField>
          ) : null}
          {kind && needsRegistration(kind, line) && line.registration === "registered" ? (
            <FormField label="登録番号（任意）" htmlFor={prefix + "-number"}>
              <Input
                id={prefix + "-number"}
                value={line.registrationNumber ?? ""}
                maxLength={24}
                onChange={(event) => update({ registrationNumber: event.target.value })}
              />
            </FormField>
          ) : null}
          {line.taxRate === "10" &&
          !line.transport &&
          !line.distance &&
          (line.receipt || line.documentId) ? (
            <Button
              type="button"
              disabled={!!lineErrorFor(line) || withLine(line).length >= 30}
              onClick={splitRate}
            >
              8% の金額を分ける
            </Button>
          ) : null}
          {postingTaxes[line.key] ? (
            <FormField label="税区分" htmlFor={prefix + "-tax"}>
              <Select
                id={prefix + "-tax"}
                value={line.taxOverride ?? ""}
                onChange={(event) => update({ taxOverride: event.target.value || undefined })}
              >
                <option value="">{postingTaxes[line.key]?.selected ? "自動" : "選択"}</option>
                {postingTaxes[line.key]?.options.map((option) => (
                  <option value={option.code} key={option.code}>
                    {option.name}
                  </option>
                ))}
              </Select>
            </FormField>
          ) : null}
          {!line.transport && showAccountingFields ? (
            <details>
              <summary className="cursor-pointer text-sm font-medium">先方番号</summary>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <FormField label="先方番号" htmlFor={`${prefix}-external-number`}>
                  <Input
                    id={`${prefix}-external-number`}
                    value={line.externalNumber ?? ""}
                    maxLength={100}
                    onChange={(event) => update({ externalNumber: event.currentTarget.value })}
                  />
                </FormField>
                <FormField label="採番者" htmlFor={`${prefix}-external-issuer`}>
                  <Input
                    id={`${prefix}-external-issuer`}
                    value={line.externalIssuer ?? ""}
                    maxLength={200}
                    onChange={(event) => update({ externalIssuer: event.currentTarget.value })}
                  />
                </FormField>
                <FormField label="別取引として記録する理由" htmlFor={`${prefix}-duplicate-reason`}>
                  <Input
                    id={`${prefix}-duplicate-reason`}
                    value={line.duplicateReason ?? ""}
                    maxLength={300}
                    onChange={(event) => update({ duplicateReason: event.currentTarget.value })}
                  />
                </FormField>
              </div>
            </details>
          ) : null}
          {lineError ? (
            <p role="alert" className="text-sm text-danger">
              {lineError}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => (lineChanged ? setConfirmLineClose(true) : setLine(null))}
            >
              入力を閉じる
            </Button>
            <ConfirmDialog
              open={confirmLineClose}
              title="明細の入力を破棄しますか"
              confirmLabel="入力を破棄する"
              variant="danger"
              onCancel={() => setConfirmLineClose(false)}
              onConfirm={() => {
                setConfirmLineClose(false);
                setLineChanged(false);
                setLine(null);
              }}
            />
            <Button size="sm" type="submit" disabled={!kind?.available}>
              明細に入れる
            </Button>
          </div>
        </form>
      ) : (
        <Button
          size="sm"
          onClick={startLine}
          disabled={saving || lines.length >= 30 || !types.some((type) => type.available)}
        >
          明細を足す
        </Button>
      )}
      {source && !report ? <PreapprovalSummary source={source} /> : null}
      {!source ? <PreapprovalReminder amount={total} threshold={threshold} /> : null}
      <details open={report || source ? true : undefined}>
        <summary className="mb-2 cursor-pointer text-sm">題とコメント</summary>
        <div className="space-y-3">
          <FormField label="題" htmlFor={`${prefix}-title`}>
            <Input
              id={`${prefix}-title`}
              name="title"
              form={prefix}
              defaultValue={report?.title ?? copy?.title ?? source?.title}
              maxLength={80}
            />
          </FormField>
          <FormField label="申請者のコメント" htmlFor={`${prefix}-comment`}>
            <Input
              id={`${prefix}-comment`}
              name="comment"
              form={prefix}
              defaultValue={report?.comment ?? ""}
              maxLength={500}
            />
          </FormField>
        </div>
      </details>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {!sheet ? <div className="flex flex-wrap justify-end gap-2">{actions}</div> : null}
    </div>
  );

  return sheet ? (
    <Sheet
      open
      wide
      title="立替精算を申請"
      {...(approvalContext ? { description: approvalContext } : {})}
      onClose={() => {
        if (saving) return;
        if (dirty) setConfirmClose(true);
        else router.replace("/me/expenses");
      }}
      footer={actions}
    >
      {body}
      <ConfirmDialog
        open={confirmClose}
        title="入力を破棄しますか"
        confirmLabel="入力を破棄する"
        variant="danger"
        onCancel={() => setConfirmClose(false)}
        onConfirm={() => router.replace("/me/expenses", { scroll: false })}
      >
        {summary}
      </ConfirmDialog>
    </Sheet>
  ) : (
    body
  );
}

function TransportFields<T extends ExpenseTransport | ExpenseDistance>({
  line,
  field,
  amount,
  recent,
  change,
}: {
  line: T;
  field: string;
  amount: string;
  recent: ExpenseTransport[];
  change: (transport: T) => void;
}) {
  const patch = (data: Partial<ExpenseTransport & ExpenseDistance>) => change({ ...line, ...data });
  return (
    <>
      {recent.length ? (
        <div className="space-y-1">
          <p className="text-xs font-bold text-muted">最近使った区間</p>
          <div className="flex flex-wrap gap-1">
            {recent.map((route) => (
              <Button
                size="sm"
                key={JSON.stringify([route.departure, route.arrival])}
                className="max-w-full whitespace-normal break-words"
                onClick={() => patch(route)}
              >
                {route.departure} → {route.arrival}（
                {route.direction === "round_trip" ? "往復" : "片道"}）
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      <div className="grid gap-3 min-[480px]:grid-cols-2">
        <FormField label="出発" htmlFor={`${field}-from`} required>
          <Input
            id={`${field}-from`}
            value={line.departure}
            maxLength={40}
            required
            onChange={(e) => patch({ departure: e.target.value })}
          />
        </FormField>
        <FormField label="到着" htmlFor={`${field}-to`} required>
          <Input
            id={`${field}-to`}
            value={line.arrival}
            maxLength={40}
            required
            onChange={(e) => patch({ arrival: e.target.value })}
          />
        </FormField>
      </div>
      <Checkbox
        label="往復"
        checked={line.direction === "round_trip"}
        onChange={(e) => patch({ direction: e.target.checked ? "round_trip" : "one_way" })}
      />
      {"distanceTenths" in line ? (
        <FormField label="片道の距離（km）" htmlFor={field + "-km"} required>
          <Input
            id={field + "-km"}
            inputMode="decimal"
            pattern="[0-9]+([.][0-9])?"
            required
            defaultValue={line.distanceTenths ? tenthsText(line.distanceTenths) : ""}
            onChange={(event) => patch({ distanceTenths: parseTenths(event.target.value) })}
          />
          <span className="text-sm">単価 {tenthsText(line.unitPriceTenths)} 円/km</span>
        </FormField>
      ) : (
        <>
          <FormField label="目的" htmlFor={`${field}-purpose`} required>
            <Input
              id={`${field}-purpose`}
              value={line.purpose}
              maxLength={60}
              required
              onChange={(e) => patch({ purpose: e.target.value })}
            />
          </FormField>
          <FormField label="片道の運賃（円）" htmlFor={`${field}-fare`} required>
            <Input
              id={`${field}-fare`}
              inputMode="numeric"
              pattern="[1-9][0-9]*"
              maxLength={9}
              value={line.oneWayFare}
              required
              onChange={(e) => patch({ oneWayFare: e.target.value })}
            />
          </FormField>
        </>
      )}
      <p className="text-sm font-semibold" aria-live="polite">
        金額 {amount ? `${yen(BigInt(amount))} 円` : "—"}
      </p>
      {"oneWayFare" in line ? (
        <p className="text-xs text-muted">
          {amount && BigInt(amount) >= 30_000n
            ? "証憑必須 · 3 万円以上"
            : "証憑任意 · 3 万円未満の電車・バス"}
        </p>
      ) : null}
    </>
  );
}
