"use client";
import { display as displayValue, type Item } from "@/lib/own/items";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { useRowStatus, SaveStatus } from "@/components/settings/inline";
import { formatDate } from "@/lib/format";
import type { previewCustomerMerge } from "@niho-finance/db";
import { mergeAction, undoMergeAction } from "../actions";
import { day, handlerName } from "../view";

type Preview = Awaited<ReturnType<typeof previewCustomerMerge>>;
type Field = Preview["rows"][number]["key"] | `own.${string}`;
const sides = ["a", "b"] as const;
const other = { a: "b", b: "a" } as const;
const grid = "grid gap-2 border-b border-border py-3 md:grid-cols-[7rem_1fr_1fr] md:gap-3";

// An unchecked box (false) is a value too.
const filled = (value: unknown) => value !== undefined && value !== null && value !== "";

export function Compare({
  preview,
  kinds,
  fields = [],
}: {
  preview: Preview;
  kinds: Record<string, string>;
  fields?: readonly Item[];
}) {
  const { a, b, initial } = preview;
  const rows = [
    ...preview.rows,
    ...preview.own.map((row) => ({ ...row, key: row.key as `own.${string}` })),
  ];
  const router = useRouter();
  const toast = useToast();
  const { pending, track, status } = useRowStatus();
  const conflicts = rows.filter((row) => row.status === "食い違う");
  const [choices, setChoices] = useState<Partial<Record<Field, "a" | "b">>>(() =>
    Object.fromEntries(conflicts.map(({ key }) => [key, initial])),
  );
  function display(side: "a" | "b", key: Field) {
    if (key.startsWith("own.")) {
      const field = fields.find((f) => "own." + f.key === key)!;
      const row = preview.own.find((r) => r.key === key)!;
      return displayValue(field, side === "a" ? row.left : row.right);
    }
    const customer = preview[side];
    if (key === "name" && customer.nameKana) return customer.name + "（" + customer.nameKana + "）";
    if (key === "kind") return kinds[customer.kind];
    if (key === "assigneeId") return handlerName(customer.assignee);
    if (key === "partnerId") return customer.partner?.name ?? "";
    return (customer[key as keyof typeof customer] as string) ?? "";
  }
  // The name, phone and mail that are not chosen stay as a contact (30 §10).
  const left = (["phone", "mobile", "email"] as const).flatMap((key) =>
    choices[key] ? [preview[other[choices[key]]][key]] : [],
  );
  const contact =
    left.length || (choices.name && !preview.sameName)
      ? [preview[other[choices.name ?? initial]].name, ...left].join(" ")
      : null;
  const count = (key: keyof Preview["a"]["_count"]) => a._count[key] + b._count[key];
  async function save() {
    const revision = (row: Preview["a"]) => ({ id: row.id, expectedRevision: row.revision });
    const result = await track(() => mergeAction({ a: revision(a), b: revision(b), choices }));
    if (!result.ok) return;
    router.replace("/customers/" + result.data.intoId);
    toast("顧客を統合しました", {
      action: {
        label: "元に戻す",
        run: () => {
          void undoMergeAction(result.data.id).then((r) =>
            r.ok ? toast("元に戻しました") : toast(r.error, { tone: "error" }),
          );
        },
      },
    });
  }
  const whole = [
    [
      "引き継ぐ物",
      `対応 ${count("records")} 件・予定 ${count("tasks")} 件・案件 ${count("deals")} 件・連絡先 ${count("contacts")} 件`,
    ],
    ...(contact ? [["連絡先に残す", contact]] : []),
  ] as const;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!pending) void save();
      }}
    >
      <div role="table" aria-label="顧客の比較">
        {conflicts.length > 0 && (
          <div role="row" className={grid + " text-sm text-muted max-md:hidden"}>
            <span role="columnheader" aria-label="欄" />
            {sides.map((side) => (
              <span key={side} role="columnheader">
                追加 {formatDate(day(preview[side].createdAt))}・対応 {preview[side]._count.records}{" "}
                件・案件 {preview[side]._count.deals} 件
              </span>
            ))}
          </div>
        )}
        {rows
          .filter((row) => filled(row.left) || filled(row.right))
          .map(({ key, label, status, left }) => (
            <div key={key} role="row" className={grid}>
              <strong role="rowheader" className="text-sm">
                {label}
              </strong>
              {status === "食い違う" ? (
                sides.map((side) => (
                  <div role="cell" className="min-w-0" key={side}>
                    <label className="flex min-h-11 cursor-pointer items-center gap-2 whitespace-pre-wrap rounded-lg border border-border px-3 py-2 has-checked:border-primary has-focus-visible:ring-2 has-focus-visible:ring-primary">
                      <input
                        type="radio"
                        name={key}
                        value={side}
                        aria-label={label + " " + display(side, key)}
                        checked={choices[key] === side}
                        onChange={() => setChoices({ ...choices, [key]: side })}
                        disabled={pending}
                        className="size-4 shrink-0 accent-[var(--primary)]"
                      />
                      {display(side, key)}
                    </label>
                  </div>
                ))
              ) : (
                <div role="cell" aria-colspan={2} className="whitespace-pre-wrap md:col-span-2">
                  {status === "連結" ? preview.memo : display(filled(left) ? "a" : "b", key)}
                </div>
              )}
            </div>
          ))}
        {whole.map(([label, value]) => (
          <div key={label} role="row" className={grid}>
            <strong role="rowheader" className="text-sm">
              {label}
            </strong>
            <div role="cell" aria-colspan={2} className="md:col-span-2">
              {value}
            </div>
          </div>
        ))}
      </div>
      {status.state === "error" && <SaveStatus status={status} asCell={false} />}
      <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] z-10 flex justify-end bg-surface py-3 md:bottom-0">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? "統合中…" : "顧客を統合する"}
        </Button>
      </div>
    </form>
  );
}
