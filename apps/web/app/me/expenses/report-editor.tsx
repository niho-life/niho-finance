"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ExpenseReportLine, ExpenseTransport } from "@niho-finance/db";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { saveExpenseReportAction } from "./actions";

type EditorLine = Omit<ExpenseReportLine, "spentOn"> & { spentOn: string; key: number };

interface Kind {
  id: string;
  name: string;
  description: string | null;
  available: boolean;
  transportDefault?: boolean;
}

export function ReportEditor({
  today,
  types,
  report,
  claimants,
  claimantId,
  recent = [],
}: {
  today: string;
  types: Kind[];
  report?: { id: string; title: string; comment: string | null; lines: ExpenseReportLine[] };
  claimants?: { id: string; name: string }[];
  claimantId?: string;
  recent?: ExpenseTransport[];
}) {
  const router = useRouter();
  const prefix = useId();
  const seq = useRef(report?.lines.length ?? 0);
  const [lines, setLines] = useState<EditorLine[]>(() =>
    (report?.lines ?? []).map((line, key) => ({ ...line, key })),
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, startTransition] = useTransition();
  const [receiptMode, setReceiptMode] = useState<number | null>(null);

  function addLine(receipt: boolean, transport?: ExpenseTransport) {
    const key = seq.current++;
    const itemId =
      (transport
        ? types.find((item) => item.available && item.transportDefault)
        : types.find((item) => item.available)
      )?.id ?? "";
    setLines((rows) => [
      ...rows,
      {
        key,
        itemId,
        spentOn: today,
        description: transport?.purpose ?? "",
        amount: transport ? fareText(transport) : "",
        ...(transport ? { transport } : {}),
      },
    ]);
    if (receipt) setReceiptMode(key);
  }

  function change(key: number, patch: Partial<EditorLine>) {
    setLines((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  function fareText(transport: ExpenseTransport): string {
    if (!/^[1-9][0-9]{0,8}$/.test(transport.oneWayFare)) return "";
    return String(BigInt(transport.oneWayFare) * (transport.direction === "round_trip" ? 2n : 1n));
  }

  function updateTransport(
    key: number,
    transport: ExpenseTransport,
    patch: Partial<ExpenseTransport>,
  ) {
    const next = { ...transport, ...patch };
    change(key, { transport: next, amount: fareText(next), description: next.purpose });
  }

  function save(form: FormData) {
    form.set("lines", JSON.stringify(lines));
    startTransition(async () => {
      const result = await saveExpenseReportAction(form);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setError(null);
      router.push(`/me/expenses/${result.data}`);
      router.refresh();
    });
  }

  return (
    <form action={save} className="flex flex-col gap-5">
      {report ? <input type="hidden" name="id" value={report.id} /> : null}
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
      <FormField label="題" htmlFor={`${prefix}-title`} required>
        <Input
          id={`${prefix}-title`}
          name="title"
          defaultValue={report?.title}
          maxLength={80}
          required
        />
      </FormField>
      <FormField label="申請者のコメント" htmlFor={`${prefix}-comment`}>
        <Input
          id={`${prefix}-comment`}
          name="comment"
          defaultValue={report?.comment ?? ""}
          maxLength={500}
        />
      </FormField>
      <section className="space-y-4">
        <h2 className="font-semibold">明細</h2>
        {lines.map((line, index) => {
          const field = `${prefix}-${line.key}`;
          const kind = types.find((type) => type.id === line.itemId);
          return (
            <fieldset key={line.key} className="min-w-0 space-y-3 border-b border-border pb-4">
              <legend className="text-sm font-semibold">明細 {index + 1}</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField label="利用日" htmlFor={`${field}-date`} required>
                  <Input
                    id={`${field}-date`}
                    type="date"
                    value={line.spentOn}
                    onChange={(e) => change(line.key, { spentOn: e.target.value })}
                    required
                  />
                </FormField>
                {line.transport ? (
                  <TransportFields
                    line={line.transport}
                    field={field}
                    amount={line.amount}
                    change={(patch) => {
                      if (line.transport) updateTransport(line.key, line.transport, patch);
                    }}
                  />
                ) : null}
                <div className={line.transport ? "sm:col-span-2" : ""}>
                  {line.transport ? (
                    <details>
                      <summary className="cursor-pointer text-sm">経費の種類を変更</summary>
                      <KindField
                        field={field}
                        types={types}
                        kind={kind}
                        value={line.itemId}
                        change={(itemId) => change(line.key, { itemId })}
                      />
                    </details>
                  ) : (
                    <KindField
                      field={field}
                      types={types}
                      kind={kind}
                      value={line.itemId}
                      change={(itemId) => change(line.key, { itemId })}
                    />
                  )}
                </div>
                {!line.transport ? (
                  <>
                    <FormField label="金額（円）" htmlFor={`${field}-amount`} required>
                      <Input
                        id={`${field}-amount`}
                        inputMode="numeric"
                        pattern="[1-9][0-9]*"
                        maxLength={9}
                        value={line.amount}
                        onChange={(e) => change(line.key, { amount: e.target.value })}
                        required
                      />
                    </FormField>
                    <FormField label="内容" htmlFor={`${field}-description`} required>
                      <Input
                        id={`${field}-description`}
                        maxLength={60}
                        value={line.description}
                        onChange={(e) => change(line.key, { description: e.target.value })}
                        required
                      />
                    </FormField>
                  </>
                ) : null}
              </div>
              <details open={receiptMode === line.key || undefined}>
                <summary className="cursor-pointer text-sm">
                  {line.documentId ? "登録済みの証憑を差し替える" : "証憑を追加"}
                </summary>
                <label className="mt-2 block min-w-0 text-sm" htmlFor={`${field}-receipt`}>
                  証憑（写真または PDF）
                </label>
                <input
                  className="max-w-full text-sm"
                  type="file"
                  id={`${field}-receipt`}
                  name={`receipt-${index}`}
                  accept="image/*,application/pdf"
                />
              </details>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setLines((rows) => rows.filter((row) => row.key !== line.key))}
              >
                明細を外す
              </Button>
            </fieldset>
          );
        })}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => addLine(true)} disabled={lines.length >= 30}>
            証憑から
          </Button>
          <Button
            size="sm"
            onClick={() =>
              addLine(false, {
                departure: "",
                arrival: "",
                direction: "round_trip",
                purpose: "",
                oneWayFare: "",
              })
            }
            disabled={
              lines.length >= 30 || !types.some((type) => type.available && type.transportDefault)
            }
          >
            交通費
          </Button>
          <Button size="sm" onClick={() => addLine(false)} disabled={lines.length >= 30}>
            手で追加
          </Button>
        </div>
        {recent.length ? (
          <div className="space-y-2">
            <p className="text-sm text-muted">最近使った区間</p>
            <div className="flex flex-wrap gap-1">
              {recent.map((item) => (
                <Button
                  key={JSON.stringify([item.departure, item.arrival])}
                  variant="ghost"
                  size="sm"
                  className="max-w-full whitespace-normal break-words"
                  onClick={() => addLine(false, item)}
                  disabled={
                    lines.length >= 30 ||
                    !types.some((type) => type.available && type.transportDefault)
                  }
                >
                  {item.departure} → {item.arrival}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
      </section>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <Button variant="primary" type="submit" disabled={saving} className="self-start">
        {report ? "保存" : "下書きを保存"}
      </Button>
    </form>
  );
}

function KindField({
  field,
  types,
  kind,
  value,
  change,
}: {
  field: string;
  types: Kind[];
  kind?: Kind | undefined;
  value: string;
  change: (id: string) => void;
}) {
  return (
    <FormField
      label="経費の種類"
      htmlFor={`${field}-kind`}
      required
      help={kind?.description ?? undefined}
    >
      <Select id={`${field}-kind`} value={value} onChange={(e) => change(e.target.value)} required>
        <option value="">選ぶ</option>
        {types
          .filter((type) => type.available || type.id === value)
          .map((type) => (
            <option key={type.id} value={type.id} disabled={!type.available}>
              {type.name}
            </option>
          ))}
      </Select>
    </FormField>
  );
}

function TransportFields({
  line,
  field,
  amount,
  change,
}: {
  line: ExpenseTransport;
  field: string;
  amount: string;
  change: (patch: Partial<ExpenseTransport>) => void;
}) {
  return (
    <>
      <FormField label="出発" htmlFor={`${field}-departure`} required>
        <Input
          id={`${field}-departure`}
          maxLength={40}
          value={line.departure}
          onChange={(e) => change({ departure: e.target.value })}
          required
        />
      </FormField>
      <FormField label="到着" htmlFor={`${field}-arrival`} required>
        <Input
          id={`${field}-arrival`}
          maxLength={40}
          value={line.arrival}
          onChange={(e) => change({ arrival: e.target.value })}
          required
        />
      </FormField>
      <FormField label="片道の運賃（円）" htmlFor={`${field}-fare`} required>
        <Input
          id={`${field}-fare`}
          inputMode="numeric"
          pattern="[1-9][0-9]*"
          maxLength={9}
          value={line.oneWayFare}
          onChange={(e) => change({ oneWayFare: e.target.value })}
          required
        />
      </FormField>
      <FormField label="片道／往復" htmlFor={`${field}-direction`}>
        <Select
          id={`${field}-direction`}
          value={line.direction}
          onChange={(e) =>
            change({ direction: e.target.value === "one_way" ? "one_way" : "round_trip" })
          }
        >
          <option value="one_way">片道</option>
          <option value="round_trip">往復</option>
        </Select>
      </FormField>
      <FormField label="目的" htmlFor={`${field}-purpose`} required>
        <Input
          id={`${field}-purpose`}
          maxLength={60}
          value={line.purpose}
          onChange={(e) => change({ purpose: e.target.value })}
          required
        />
      </FormField>
      <div className="space-y-1 sm:col-span-2">
        <p className="font-semibold" aria-live="polite">
          合計 {amount ? `${BigInt(amount).toLocaleString("ja-JP")} 円` : "—"}
        </p>
        <p className="text-sm text-muted">
          {amount && BigInt(amount) >= 30_000n
            ? "3 万円以上の交通費は証憑を追加してください。"
            : "電車・バスは、区間と目的があれば領収書なしで申請できます。"}
        </p>
      </div>
    </>
  );
}
