"use client";
import { useMemo, useState } from "react";
import type { ImportPreview, ImportChoice, Mapping, importFields } from "@niho-finance/db";
import { Button } from "@/components/ui/button";
import { Input, Select, FormField } from "@/components/ui/form";
import { Table, TableHead, TableRow, Th, Td } from "@/components/ui/table";
import type { Context } from "../data";

type Row = ImportPreview["rows"][number];
type Choices = Record<number, ImportChoice>;
type Settings = { mapping?: Mapping; assigneeId?: string; source?: string };
const filters = ["すべて", "新規", "一致", "要確認", "変更なし", "取り込めない"] as const;
const columns = {
  columns: "3rem minmax(0,2fr) minmax(0,1fr) minmax(0,1.8fr) minmax(0,1fr) minmax(0,2fr)",
  mobileColumns: "minmax(0,1fr) minmax(0,1fr)",
};
function choices(name?: string) {
  return (
    <>
      <option value="append">追記{name && "・" + name}</option>
      <option value="separate">別の顧客として追加</option>
      <option value="skip">取り込まない</option>
    </>
  );
}
function Choice({
  row,
  value,
  onChange,
}: {
  row: Row;
  value: ImportChoice;
  onChange: (choice: ImportChoice) => void;
}) {
  if (row.reason) return <span className="text-danger">{row.reason}</span>;
  if (row.first !== row.number) return <span>{row.first} 行目と同じ顧客</span>;
  if (row.relation === "新規") return <>追加</>;
  if (row.relation === "変更なし") return <>変更なし</>;
  return (
    <>
      <Select
        aria-label={row.number + " 行目の取り込み方"}
        value={value}
        onChange={(e) => onChange(e.target.value as ImportChoice)}
      >
        {choices(row.match?.name)}
      </Select>
      <span className="block text-xs text-muted">
        {row.clues.map((s) => "同じ" + s).join("・")}
      </span>
    </>
  );
}
/** What was mended, and the values that stay out because the customer already has one. */
function remarks(row: Row, choice: ImportChoice) {
  const unused = row.unused.length > 0 && (row.relation !== "要確認" || choice === "append");
  return [...row.notices, ...(unused ? ["使わない値: " + row.unused.join("、")] : [])].join("・");
}
function summarize(rows: Row[], selected: Choices, filter: string) {
  const counts: Record<string, number> = { すべて: rows.length };
  const visible: Row[] = [];
  const added = new Set<number>(),
    appended = new Set<string>();
  for (const row of rows) {
    counts[row.relation] = (counts[row.relation] ?? 0) + 1;
    if (filter === "すべて" || filter === row.relation) visible.push(row);
    if (row.reason || row.relation === "変更なし") continue;
    const choice = selected[row.first] ?? (row.relation === "一致" ? "append" : "separate");
    if (choice === "append" && row.match && row.canAppend) appended.add(row.match.id);
    if (choice === "separate") added.add(row.first);
  }
  return { counts, visible, added: added.size, appended: appended.size };
}
export function Review({
  context,
  fields,
  preview,
  settings,
  change,
  submit,
  busy,
}: {
  context: Context;
  fields: typeof importFields;
  preview: ImportPreview;
  settings: Settings;
  change: (settings: Settings) => void;
  submit: (choices: Choices) => Promise<void>;
  busy: boolean;
}) {
  const [selected, setSelected] = useState<Choices>({});
  const [filter, setFilter] = useState<string>("すべて");
  const [limit, setLimit] = useState(50);
  const { counts, visible, added, appended } = useMemo(
    () => summarize(preview.rows, selected, filter),
    [preview.rows, selected, filter],
  );
  const ignored = preview.columns.filter((c) => !c.field).map((c) => c.title || "空欄");
  const handlers = new Map(context.handlers.map((h) => [h.id, h.name]));
  return (
    <>
      <details open={!preview.hasName} className="my-4">
        <summary className="cursor-pointer py-2 font-bold">
          {preview.columns.length} 列のうち {preview.columns.length - ignored.length}{" "}
          列を取り込みます
          {ignored.length > 0 && "（取り込まない列: " + ignored.join("、") + "）"}
        </summary>
        <Table label="列の対応">
          <TableHead columns="1fr 2fr 1fr">
            <Th>見出し</Th>
            <Th>例</Th>
            <Th>入れる項目</Th>
          </TableHead>
          {preview.columns.map((col, index) => (
            <TableRow
              key={index}
              columns="1fr 2fr 1fr"
              mobileColumns="1fr 1fr"
              className="whitespace-normal"
            >
              <Td>{col.title}</Td>
              <Td>{col.examples.join("、")}</Td>
              <Td sm="full">
                <Select
                  aria-label={col.title + "の項目"}
                  disabled={busy}
                  value={col.field}
                  onChange={(e) => {
                    const mapping = preview.columns.map((c) => c.field);
                    mapping[index] = e.target.value as Mapping[number];
                    change({ ...settings, mapping });
                  }}
                >
                  <option value="">取り込まない</option>
                  {Object.entries(fields).map(([group, items]) => (
                    <optgroup key={group} label={group}>
                      {items.map((item) => (
                        <option key={item}>{item}</option>
                      ))}
                    </optgroup>
                  ))}
                </Select>
              </Td>
            </TableRow>
          ))}
        </Table>
      </details>
      {!preview.hasName ? (
        <p role="alert" className="text-danger">
          顧客名か会社名か氏名の列を選んでください
        </p>
      ) : (
        <>
          <h2 className="font-bold">空欄の行に入れる値</h2>
          <div className="my-3 flex flex-wrap gap-3">
            <FormField label="担当" htmlFor="handler">
              <Select
                id="handler"
                disabled={busy}
                value={settings.assigneeId ?? ""}
                onChange={(e) => change({ ...settings, assigneeId: e.target.value })}
              >
                <option value="">未設定</option>
                {context.handlers.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="きっかけ" htmlFor="source">
              <Input
                id="source"
                disabled={busy}
                defaultValue={settings.source}
                onBlur={(e) => {
                  if (e.target.value !== (settings.source ?? ""))
                    change({ ...settings, source: e.target.value });
                }}
              />
            </FormField>
          </div>
          <div className="my-4 flex flex-wrap items-center gap-2">
            {filters
              .filter((key) => counts[key])
              .map((key) => (
                <Button
                  key={key}
                  size="sm"
                  variant={key === filter ? "primary" : "ghost"}
                  aria-pressed={filter === key}
                  onClick={() => {
                    setFilter(key);
                    setLimit(50);
                  }}
                >
                  {key} {counts[key]}
                </Button>
              ))}
            {["一致", "要確認"].includes(filter) && (
              <Select
                aria-label="表示中の行をまとめて"
                value=""
                onChange={(e) => {
                  const value = e.target.value as ImportChoice;
                  const next = { ...selected };
                  for (const row of visible) if (row.first === row.number) next[row.number] = value;
                  setSelected(next);
                }}
              >
                <option value="" disabled>
                  表示中の行をまとめて
                </option>
                {choices()}
              </Select>
            )}
          </div>
          <Table label="取り込みの確認">
            <TableHead {...columns}>
              {["行", "顧客", "連絡先", "電話とメール", "担当", "取り込み方"].map((h) => (
                <Th key={h}>{h}</Th>
              ))}
            </TableHead>
            {visible.slice(0, limit).map((row) => {
              const { customer: c, contact: p } = row;
              const phone = [c.phone, c.mobile, c.email, p?.phone, p?.mobile, p?.email]
                .filter(Boolean)
                .join(" ");
              const handler = handlers.get(c.assigneeId ?? "") ?? "未設定";
              const choice =
                selected[row.first] ?? (row.relation === "一致" ? "append" : "separate");
              const remark = remarks(row, choice);
              return (
                <TableRow key={row.number} {...columns} className="whitespace-normal">
                  <Td sm="hide">{row.number}</Td>
                  <Td sm="full">
                    <span className="md:hidden">{row.number} </span>
                    <b>{c.name}</b>
                    <span className="block text-xs text-muted">
                      {context.kinds[c.kind]} {c.nameKana}
                      {row.records > 0 && ` 対応 ${row.records} 件`}
                    </span>
                    <span className="md:hidden">
                      {p?.name} {handler}
                    </span>
                  </Td>
                  <Td sm="hide">{p?.name}</Td>
                  <Td sm="full">{phone}</Td>
                  <Td sm="hide">{handler}</Td>
                  <Td sm="full">
                    <Choice
                      row={row}
                      value={choice}
                      onChange={(value) => setSelected({ ...selected, [row.number]: value })}
                    />
                  </Td>
                  {remark && <Td className="col-span-full text-xs text-muted">{remark}</Td>}
                </TableRow>
              );
            })}
          </Table>
          {visible.length > limit && (
            <Button className="mt-3" variant="ghost" onClick={() => setLimit(limit + 50)}>
              さらに表示
            </Button>
          )}
          <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] z-10 flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface py-3 md:bottom-0">
            <b>
              追加 {added} 件・追記 {appended} 件
            </b>
            <Button
              variant="primary"
              disabled={busy || added + appended === 0}
              onClick={() => void submit(selected)}
            >
              顧客を取り込む
            </Button>
          </div>
        </>
      )}
    </>
  );
}
