"use client";

import type { listWorkflowForms } from "@niho-finance/db";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Switch } from "@/components/ui/switch";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { reorderFormsAction, setFormActiveAction } from "./actions";
import { moved, MoveButtons } from "./move-buttons";

type Form = Awaited<ReturnType<typeof listWorkflowForms>>[number];
const COLUMNS = {
  columns: "minmax(0,1fr) 7rem 5rem 5.5rem",
  mobileColumns: "minmax(0,1fr) auto auto",
};

export function RequestFormList({ forms }: { forms: readonly Form[] }) {
  const [rows, setRows] = useState(forms);
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const router = useRouter();
  const toast = useToast();

  function save(next: readonly Form[], action: () => ReturnType<typeof setFormActiveAction>) {
    const before = rows;
    setRows(next);
    start(async () => {
      setError("");
      const result = await action();
      if (result.ok) router.refresh();
      else {
        setRows(before);
        setError(result.error);
      }
    });
  }

  return (
    <>
      {error ? (
        <p role="alert" className="mb-3 text-sm font-bold text-danger">
          {error}
        </p>
      ) : null}
      <Table label="申請の様式" className="max-w-3xl">
        <TableHead {...COLUMNS}>
          <Th>名前</Th>
          <Th align="right">進行中（件）</Th>
          <Th>使う</Th>
          <Th>並び</Th>
        </TableHead>
        {rows.map((form, index) => (
          <TableRow key={form.id} {...COLUMNS} muted={!form.isActive}>
            <Td>
              <Link
                href={`/settings/request-forms/${form.id}`}
                className="block break-words py-1 font-semibold hover:underline"
              >
                {form.name}
              </Link>
              {form.description ? (
                <span className="block break-words text-xs text-muted">{form.description}</span>
              ) : null}
            </Td>
            <Td sm="hide" align="right">
              {form.openCount}
            </Td>
            <Td>
              <Switch
                label={`${form.name}を使う`}
                checked={form.isActive}
                disabled={pending}
                onCheckedChange={(isActive) =>
                  save(
                    rows.map((row) => (row.id === form.id ? { ...row, isActive } : row)),
                    async () => {
                      const result = await setFormActiveAction(form.id, form.revision, isActive);
                      if (result.ok)
                        toast(isActive ? "使えるようにしました" : "使うのをやめました");
                      return result;
                    },
                  )
                }
              />
            </Td>
            <Td>
              <MoveButtons
                name={form.name}
                index={index}
                count={rows.length}
                disabled={pending}
                onMove={(to) => {
                  const next = moved(rows, index, to);
                  save(next, () => reorderFormsAction(next.map(({ id }) => id)));
                }}
              />
            </Td>
          </TableRow>
        ))}
      </Table>
    </>
  );
}
