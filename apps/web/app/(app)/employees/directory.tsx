"use client";

import type { DirectoryEmployee, previewEmployeeCsv } from "@niho-finance/db";
import { displayDate } from "@niho-finance/ledger";
import { useId, useState, useTransition } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { FormField, Input, Select } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import type { ActionError } from "@/lib/action-types";
import { importAction, previewAction, saveAction } from "./actions";

const columns = {
  columns: "minmax(0,1.5fr) minmax(0,0.7fr) minmax(0,1fr) minmax(0,2fr) minmax(0,0.7fr)",
  mobileColumns: "minmax(0,1fr) auto",
};

export function Directory({
  rows,
  owner,
  add,
  today,
  children,
  bankSettings,
}: {
  rows: DirectoryEmployee[];
  owner: boolean;
  add: boolean;
  today: string;
  children: React.ReactNode;
  bankSettings?: React.ReactNode[];
}) {
  const [editing, setEditing] = useState<DirectoryEmployee | null | undefined>(
    add ? null : undefined,
  );
  const [csv, setCsv] = useState(false);
  const addButton = (
    <Button variant="primary" onClick={() => setEditing(null)}>
      従業員を追加する
    </Button>
  );
  return (
    <>
      <PageHeader
        title="従業員"
        actions={
          <>
            {rows.length > 0 && addButton}
            <Button onClick={() => setCsv(true)}>CSV を取り込む</Button>
          </>
        }
      />
      {children}
      {rows.length === 0 ? (
        <EmptyState title="従業員がいません" action={addButton} />
      ) : (
        <Table label="従業員">
          <TableHead {...columns}>
            <Th>名前</Th>
            <Th>区分</Th>
            <Th>入社日</Th>
            <Th>メール</Th>
            <Th>状態</Th>
          </TableHead>
          {rows.map((row, index) => (
            <TableRow key={row.id} {...columns} muted={!row.isActive}>
              <Td>
                <button
                  className="min-h-11 break-all text-left font-bold underline underline-offset-4"
                  onClick={() => setEditing(row)}
                >
                  {row.name}
                </button>
                {bankSettings?.[index] ? <div className="mt-1">{bankSettings[index]}</div> : null}
              </Td>
              <Td>{row.kind === "officer" ? "役員" : "従業員"}</Td>
              <Td label="入社日">{row.hiredOn ? displayDate(row.hiredOn) : "—"}</Td>
              <Td label="メール" className="break-all" sm="full">
                {row.email ?? "—"}
              </Td>
              <Td>{!row.isActive ? "無効" : row.leftOn && row.leftOn < today ? "退職" : "在職"}</Td>
            </TableRow>
          ))}
        </Table>
      )}
      {editing !== undefined && (
        <EmployeeSheet row={editing} owner={owner} close={() => setEditing(undefined)} />
      )}
      {csv && <CsvSheet owner={owner} close={() => setCsv(false)} />}
    </>
  );
}

function EmployeeSheet({
  row,
  owner,
  close,
}: {
  row: DirectoryEmployee | null;
  owner: boolean;
  close: () => void;
}) {
  const id = useId();
  const toast = useToast();
  const [error, setError] = useState<ActionError | null>(null);
  const [pending, start] = useTransition();
  const field = (name: string, label: string, required = false) => ({
    htmlFor: id + name,
    label,
    required,
    error: error?.fieldErrors[name],
  });
  return (
    <Sheet
      open
      title={row?.name ?? "従業員の追加"}
      onClose={() => {
        if (!pending) close();
      }}
      footer={
        <>
          <Button variant="ghost" disabled={pending} onClick={close}>
            キャンセル
          </Button>
          <Button type="submit" variant="primary" form={id} disabled={pending}>
            {pending ? "保存中…" : row ? "変更を保存する" : "登録する"}
          </Button>
        </>
      }
    >
      <form
        id={id}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          start(async () => {
            const result = await saveAction(row?.id ?? null, form);
            if (!result.ok) return setError(result);
            toast(row ? "変更を保存しました" : "従業員を登録しました");
            close();
          });
        }}
      >
        {error?.formError && (
          <p role="alert" className="text-danger">
            {error.formError}
          </p>
        )}
        <FormField {...field("name", "名前", true)}>
          <Input id={id + "name"} name="name" required maxLength={100} defaultValue={row?.name} />
        </FormField>
        <FormField {...field("kind", "区分")}>
          <Select id={id + "kind"} name="kind" defaultValue={row?.kind ?? "employee"}>
            <option value="employee">従業員</option>
            <option value="officer">役員</option>
          </Select>
        </FormField>
        <FormField {...field("hiredOn", "入社日", true)}>
          <Input
            type="date"
            id={id + "hiredOn"}
            name="hiredOn"
            required
            defaultValue={row?.hiredOn ?? ""}
          />
        </FormField>
        <FormField {...field("leftOn", "退職日")}>
          <Input type="date" id={id + "leftOn"} name="leftOn" defaultValue={row?.leftOn ?? ""} />
        </FormField>
        {owner && !row?.email && (
          <FormField {...field("email", "メール")}>
            <Input id={id + "email"} type="email" name="email" maxLength={254} />
          </FormField>
        )}
      </form>
    </Sheet>
  );
}

type Preview = Awaited<ReturnType<typeof previewEmployeeCsv>>;

function CsvSheet({ owner, close }: { owner: boolean; close: () => void }) {
  const toast = useToast();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [source, setSource] = useState<{ form: FormData; preview: Preview } | null>(null);
  const [lines, setLines] = useState<number[]>([]);
  const sample =
    "名前,区分,入社日" +
    (owner ? ",メール" : "") +
    "\r\n架空 花子,従業員,2027-01-01" +
    (owner ? ",hanako@example.com" : "") +
    "\r\n";
  const rows = source?.preview.rows ?? [];
  const blocked = rows.some((row) => row.errors.length > 0);
  return (
    <Sheet
      open
      wide
      title="従業員の一括登録"
      onClose={() => {
        if (!pending) close();
      }}
      footer={
        <>
          <Button variant="ghost" disabled={pending} onClick={close}>
            キャンセル
          </Button>
          <Button
            variant="primary"
            disabled={pending || !source || blocked || !lines.length}
            onClick={() => {
              if (!source) return;
              start(async () => {
                const result = await importAction(source.form, source.preview.version, lines);
                if (!result.ok) return setError(result.error);
                toast(result.data + " 人を登録しました");
                close();
              });
            }}
          >
            {pending ? "処理中…" : lines.length + " 人を登録する"}
          </Button>
        </>
      }
    >
      <div className="flex flex-wrap gap-2">
        <a
          className={buttonClass({ variant: "secondary" })}
          download="employees.csv"
          href={"data:text/csv;charset=utf-8," + encodeURIComponent("\uFEFF" + sample)}
        >
          見本を取得する
        </a>
        <label
          className={buttonClass({ variant: "secondary" }) + " cursor-pointer focus-within:outline"}
        >
          CSV を選ぶ
          <input
            className="sr-only"
            type="file"
            disabled={pending}
            accept=".csv,text/csv"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (!file) return;
              event.currentTarget.value = "";
              const form = new FormData();
              form.set("csv", file);
              setError("");
              setSource(null);
              setLines([]);
              start(async () => {
                const result = await previewAction(form);
                if (!result.ok) return setError(result.error);
                setSource({ form, preview: result.data });
                setLines(
                  result.data.rows
                    .filter((row) => !row.duplicate && !row.repeated && !row.errors.length)
                    .map((row) => row.line),
                );
              });
            }}
          />
        </label>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-danger">
          {error}
        </p>
      )}
      <ul className="mt-3 divide-y divide-border">
        {rows.map((row) => (
          <li key={row.line} className="py-3 text-sm">
            <label className="flex min-h-11 items-start gap-3">
              <input
                type="checkbox"
                className="mt-1"
                disabled={pending || row.errors.length > 0}
                checked={lines.includes(row.line)}
                onChange={(event) =>
                  setLines(
                    event.currentTarget.checked
                      ? [...lines, row.line]
                      : lines.filter((line) => line !== row.line),
                  )
                }
              />
              <span className="min-w-0 break-all">
                <span className="font-bold">
                  {row.line} 行目 {row.name}
                </span>
                <span className="block text-muted">
                  {row.kind === "officer" ? "役員" : row.kind === "employee" ? "従業員" : "—"}{" "}
                  {row.hiredOn} {row.email}
                </span>
                {row.duplicate && <span className="block">登録済みの名前</span>}
                {row.repeated && <span className="block">CSV 内の同名</span>}
                {row.errors.map((message) => (
                  <span key={message} className="block text-danger">
                    {message}
                  </span>
                ))}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
