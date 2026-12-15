"use client";

import { formatYen, parseYenInput } from "@niho-finance/ledger";
import { residentTaxMonthly } from "@niho-finance/payroll";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { importNoticesAction, saveDesignationAction, saveNoticeAction } from "./actions";

const months = [6, 7, 8, 9, 10, 11, 12, 1, 2, 3, 4, 5];
type Person = { id: string; name: string };
type Notice = {
  employeeId: string;
  name: string;
  municipality: string;
  designation: string | null;
  amounts: string[];
};

export function Notices({
  year,
  people,
  notices,
  showNotices,
}: {
  year: number;
  people: Person[];
  notices: Notice[];
  showNotices: boolean;
}) {
  const [open, setOpen] = useState<"notice" | "designation" | null>(null);
  const [employment, setEmployment] = useState("");
  const [municipality, setMunicipality] = useState("");
  const [annual, setAnnual] = useState("");
  const [overrides, setOverrides] = useState<Record<number, string>>({});
  const [designation, setDesignation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const id = useId();
  const toast = useToast();
  const choices = [
    ...new Map(
      [...people, ...notices.map(({ employeeId, name }) => ({ id: employeeId, name }))].map(
        (person) => [person.id, person],
      ),
    ).values(),
  ];
  const total = parseYenInput(annual) ?? 0n;
  const amounts = residentTaxMonthly(total >= 0n ? total : 0n).map(
    (amount, i) => overrides[i] ?? amount.toString(),
  );

  function selectPerson(employeeId: string) {
    const notice = notices.find((row) => row.employeeId === employeeId);
    setEmployment(employeeId);
    setMunicipality(notice?.municipality ?? "");
    if (notice) {
      const actual = notice.amounts.map(BigInt);
      const sum = actual.reduce((a, b) => a + b, 0n);
      setAnnual(sum.toString());
      const generated = residentTaxMonthly(sum);
      setOverrides(
        Object.fromEntries(
          actual.flatMap((amount, i) => (amount === generated[i] ? [] : [[i, amount.toString()]])),
        ),
      );
    } else {
      setAnnual("");
      setOverrides({});
    }
  }

  function save() {
    start(async () => {
      const result =
        open === "designation"
          ? await saveDesignationAction({ municipality, designation })
          : await saveNoticeAction({ year, employeeId: employment, municipality, annual, amounts });
      setError(result.ok ? null : result.error);
      if (result.ok) {
        toast(open === "designation" ? "指定番号を登録しました" : "通知書の額を保存しました");
        setOpen(null);
      }
    });
  }

  return (
    <>
      <div className="flex flex-wrap items-start gap-3">
        <Button
          variant="primary"
          disabled={choices.length === 0}
          onClick={() => {
            selectPerson(choices[0]?.id ?? "");
            setError(null);
            setOpen("notice");
          }}
        >
          通知書の額を入れる
        </Button>
        <details className="text-sm">
          <summary className="cursor-pointer p-2 font-bold">取り込む</summary>
          <FormField
            label="通知書の CSV"
            htmlFor={`${id}-csv`}
            help="従業員、市区町村、年税額。月ごとの通知額を使う場合は 6月〜翌 5月の列も追加します"
          >
            <Input
              id={`${id}-csv`}
              type="file"
              accept=".csv,text/csv"
              disabled={pending}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (!file) return;
                const data = new FormData();
                data.set("file", file);
                start(async () => {
                  const result = await importNoticesAction(year, data);
                  setError(result.ok ? null : result.error);
                  if (result.ok) toast(`${result.data} 人の通知額を保存しました`);
                });
              }}
            />
          </FormField>
        </details>
      </div>
      {error && !open ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {!showNotices ? null : notices.length === 0 ? (
        <p className="text-sm text-muted">今年度の通知額はまだ登録されていません。</p>
      ) : (
        <div className="divide-y divide-border rounded-card border border-border bg-surface">
          <div className="hidden grid-cols-[1.15fr_1.15fr_1fr_1fr_1fr] gap-3 px-4 py-2 text-xs font-bold text-muted sm:grid">
            <span>従業員</span>
            <span>市区町村</span>
            <span>6 月（円）</span>
            <span>7 月から（円）</span>
            <span>年度の計（円）</span>
          </div>
          {notices.map((record) => {
            const values = record.amounts.map(BigInt);
            const later = values[1] ?? 0n;
            const changes = values.flatMap((amount, i) =>
              i >= 2 && amount !== values[i - 1]
                ? [
                    `${months[i]} 月から ${amount === 0n ? "給与から控除なし" : `${formatYen(amount)} 円`}`,
                  ]
                : [],
            );
            const numbers = [
              formatYen(values[0] ?? 0n),
              formatYen(later),
              formatYen(values.reduce((a, b) => a + b, 0n)),
            ];
            return (
              <details key={record.employeeId} className="p-3 sm:px-4">
                <summary className="grid cursor-pointer grid-cols-2 gap-2 text-sm sm:grid-cols-[1.15fr_1.15fr_1fr_1fr_1fr]">
                  <span className="break-words font-bold">{record.name}</span>
                  <span className="break-words">{record.municipality}</span>
                  {numbers.map((number, i) => (
                    <span key={i}>
                      <span className="mr-1 text-muted sm:hidden">
                        {["6 月", "7 月から", "年度の計"][i]}
                      </span>
                      {number}
                      <span className="sm:hidden"> 円</span>
                    </span>
                  ))}
                </summary>
                {changes.length ? <p className="mt-2 text-sm">{changes.join(" · ")}</p> : null}
                {!record.designation ? (
                  <Button
                    size="sm"
                    className="mt-2"
                    onClick={() => {
                      setMunicipality(record.municipality);
                      setDesignation("");
                      setError(null);
                      setOpen("designation");
                    }}
                  >
                    指定番号を入れる
                  </Button>
                ) : null}
                <dl className="my-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                  {months.map((month, i) => (
                    <div
                      className="flex justify-between gap-2 border-b border-border pb-1"
                      key={month}
                    >
                      <dt>{month} 月</dt>
                      <dd>{formatYen(values[i] ?? 0n)} 円</dd>
                    </div>
                  ))}
                </dl>
                <Button
                  size="sm"
                  onClick={() => {
                    selectPerson(record.employeeId);
                    setError(null);
                    setOpen("notice");
                  }}
                >
                  通知額を変更
                </Button>
              </details>
            );
          })}
        </div>
      )}
      <Sheet
        open={open !== null}
        onClose={() => {
          if (!pending) setOpen(null);
        }}
        title={open === "designation" ? "指定番号の登録" : "通知書の額"}
        footer={
          <Button
            variant="primary"
            disabled={
              pending ||
              !municipality.trim() ||
              (open === "notice" ? !employment || !annual : !designation.trim())
            }
            onClick={save}
          >
            保存
          </Button>
        }
      >
        <div className="space-y-4">
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          {open === "designation" ? (
            <FormField label={`${municipality}の指定番号`} htmlFor={`${id}-designation`}>
              <Input
                id={`${id}-designation`}
                value={designation}
                onChange={(event) => setDesignation(event.currentTarget.value)}
              />
            </FormField>
          ) : (
            <>
              <FormField label="従業員" htmlFor={`${id}-employee`}>
                <Select
                  id={`${id}-employee`}
                  value={employment}
                  onChange={(event) => selectPerson(event.currentTarget.value)}
                >
                  {choices.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField label="市区町村" htmlFor={`${id}-municipality`}>
                <Input
                  id={`${id}-municipality`}
                  value={municipality}
                  onChange={(event) => setMunicipality(event.currentTarget.value)}
                />
              </FormField>
              <FormField label="年税額（円）" htmlFor={`${id}-annual`}>
                <MoneyInput
                  id={`${id}-annual`}
                  value={annual}
                  onValueChange={(value) => {
                    setAnnual(value);
                    setOverrides({});
                  }}
                />
              </FormField>
              <p className="text-sm">
                6 月 {formatYen(parseYenInput(amounts[0] ?? "") ?? 0n)} 円 · 7 月から{" "}
                {formatYen(parseYenInput(amounts[1] ?? "") ?? 0n)} 円
              </p>
              <details>
                <summary className="cursor-pointer text-sm font-bold">違う月の額を直す</summary>
                <div className="mt-3 grid grid-cols-2 gap-3">
                  {months.map((month, i) => (
                    <FormField label={`${month} 月（円）`} htmlFor={`${id}-month-${i}`} key={month}>
                      <MoneyInput
                        id={`${id}-month-${i}`}
                        value={amounts[i] ?? ""}
                        className="w-full min-w-0"
                        onValueChange={(value) => setOverrides({ ...overrides, [i]: value })}
                      />
                    </FormField>
                  ))}
                </div>
              </details>
            </>
          )}
        </div>
      </Sheet>
    </>
  );
}
