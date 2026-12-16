"use client";

import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { ExpenseReportLine, ExpenseTransport } from "@niho-finance/db";
import { InfoButton } from "@/components/ui/info-button";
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
import { expenseReportAction, saveExpenseReportAction } from "./actions";

type EditorLine = Omit<ExpenseReportLine, "spentOn"> & {
  spentOn: string;
  key: number;
  receipt?: File;
};

interface Kind {
  id: string;
  name: string;
  description: string | null;
  available: boolean;
  transportDefault?: boolean;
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
  claimants,
  claimantId,
  recent = [],
  sheet = false,
  approvalContext,
  source = null,
  threshold = null,
  allowSubmit = !report,
}: {
  today: string;
  types: Kind[];
  report?: { id: string; title: string; comment: string | null; lines: ExpenseReportLine[] };
  claimants?: { id: string; name: string }[];
  claimantId?: string;
  recent?: ExpenseTransport[];
  sheet?: boolean;
  approvalContext?: string | undefined;
  source?: PreapprovalReference | null;
  threshold?: bigint | null;
  allowSubmit?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const prefix = useId();
  const seq = useRef(report?.lines.length ?? 0);
  const [savedId, setSavedId] = useState(report?.id);
  const [lines, setLines] = useState<EditorLine[]>(() =>
    (report?.lines ?? []).map((line, key) => ({ ...line, key })),
  );
  const [line, setLine] = useState<EditorLine | null>(null);
  const [lineError, setLineError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, startTransition] = useTransition();
  const kind = line ? types.find((type) => type.id === line.itemId) : undefined;
  const total = lines.reduce((sum, row) => sum + BigInt(row.amount), 0n);

  function startLine() {
    const suggested = !report && source && !lines.length ? source : null;
    const first =
      (suggested ? types.find((type) => type.available && !type.transportDefault) : undefined) ??
      types.find((type) => type.available && type.transportDefault) ??
      types.find((type) => type.available);
    if (!first) return;
    setLineError(null);
    setLine({
      key: seq.current++,
      itemId: first.id,
      spentOn: today,
      description: suggested?.title ?? "",
      amount: suggested && !first.transportDefault ? String(suggested.estimatedAmount) : "",
      ...(first.transportDefault ? { transport: EMPTY_TRANSPORT } : {}),
    });
  }

  function update(patch: Partial<EditorLine>) {
    setLine((current) => current && { ...current, ...patch });
  }

  function updateTransport(transport: ExpenseTransport) {
    update({ transport, amount: fareText(transport), description: transport.purpose });
  }

  function addLine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!line) return;
    if (
      !line.amount ||
      BigInt(line.amount) > 999_999_999n ||
      !line.description.trim() ||
      (line.transport && (!line.transport.departure.trim() || !line.transport.arrival.trim()))
    ) {
      setLineError("利用区間、内容、金額を確認してください");
      return;
    }
    setLines((rows) =>
      rows.some((row) => row.key === line.key)
        ? rows.map((row) => (row.key === line.key ? line : row))
        : [...rows, line],
    );
    setLine(null);
    setLineError(null);
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const submitting = allowSubmit && submitter?.getAttribute("value") === "submit";
    if (line) {
      setError("入力中の明細を入れるか、入力を閉じてください");
      return;
    }
    if (savedId) form.set("id", savedId);
    const enteredTitle = form.get("title");
    if (typeof enteredTitle !== "string" || !enteredTitle.trim()) {
      const first = lines[0];
      const title =
        lines.length > 1 ? `立替精算 ${lines.length} 件` : first?.description || "立替精算の下書き";
      form.set("title", title);
    }
    if (source && !report && !savedId) form.set("preapprovalId", source.id);
    form.set(
      "lines",
      JSON.stringify(
        lines.map(({ receipt, key: _key, ...item }, index) => {
          if (receipt) form.set(`receipt-${index}`, receipt);
          return item;
        }),
      ),
    );
    setError(null);
    startTransition(async () => {
      const result = await saveExpenseReportAction(form);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const id = result.data;
      setSavedId(id);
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
        disabled={saving || (allowSubmit && lines.length === 0)}
      >
        {allowSubmit ? "申請する" : "保存"}
      </Button>
    </>
  );

  const body = (
    <div className="space-y-4">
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
                    setLine(item);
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
                  onClick={() => setLines((rows) => rows.filter((row) => row.key !== item.key))}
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
      {line ? (
        <form onSubmit={addLine} className="space-y-3 border-t border-border pt-4">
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
                const transport = next?.transportDefault
                  ? (line.transport ?? EMPTY_TRANSPORT)
                  : undefined;
                update({
                  itemId: e.target.value,
                  transport,
                  amount: transport ? fareText(transport) : line.amount,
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
              onChange={(e) => update({ spentOn: e.target.value })}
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
            </>
          )}
          {!line.transport ? (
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
          {lineError ? (
            <p role="alert" className="text-sm text-danger">
              {lineError}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setLine(null)}>
              入力を閉じる
            </Button>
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
              defaultValue={report?.title ?? source?.title}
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
        if (!saving) router.replace("/me/expenses");
      }}
      footer={actions}
    >
      {body}
    </Sheet>
  ) : (
    body
  );
}

function TransportFields({
  line,
  field,
  amount,
  recent,
  change,
}: {
  line: ExpenseTransport;
  field: string;
  amount: string;
  recent: ExpenseTransport[];
  change: (transport: ExpenseTransport) => void;
}) {
  const patch = (data: Partial<ExpenseTransport>) => change({ ...line, ...data });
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
                onClick={() => change(route)}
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
      <p className="text-sm font-semibold" aria-live="polite">
        金額 {amount ? `${yen(BigInt(amount))} 円` : "—"}
      </p>
      <p className="text-xs text-muted">
        {amount && BigInt(amount) >= 30_000n
          ? "証憑必須 · 3 万円以上"
          : "証憑任意 · 3 万円未満の電車・バス"}
      </p>
    </>
  );
}
