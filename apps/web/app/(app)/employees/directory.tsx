"use client";

import type { DirectoryEmployee } from "@niho-finance/db";
import { displayDate } from "@niho-finance/ledger";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { FormField, Input, Select } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import type { ActionError } from "@/lib/action-types";
import { CsvButton } from "./csv-sheet";
import { saveAction } from "./actions";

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
            <CsvButton owner={owner} />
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
