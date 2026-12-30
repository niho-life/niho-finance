"use client";
import type { loadCarriedTrades, previewCarriedTrades } from "@niho-finance/db";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Checkbox, FormField, Input, Select, Textarea } from "@/components/ui/form";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { previewCarriedTradesAction, registerCarriedTradesAction } from "./actions";
import { readRows } from "./rows";

type View = Awaited<ReturnType<typeof loadCarriedTrades>>;
type Review = Awaited<ReturnType<typeof previewCarriedTrades>> & ReturnType<typeof readRows>;
const money = (amount: bigint) => formatYenDisplay(amount) + " 円";
const cell = "px-3 py-2 text-right num whitespace-nowrap";
const REVIEW_COLUMNS = {
  columns: "minmax(8rem,1.2fr) minmax(8rem,2fr) 5rem 6rem 6rem 6.5rem",
  mobileColumns: "minmax(0,1fr) auto",
};
const TRADE_COLUMNS = {
  columns: "minmax(10rem,2fr) minmax(9rem,1.2fr) 6.5rem 8rem 8rem",
  mobileColumns: "minmax(0,1fr) auto",
};
/** The table leaves out loans, stock and the like, unless a trade is carried on them. */
const TRADE_ACCOUNTS = ["売掛金", "未収金", "未収入金", "買掛金", "未払金"];
const isTradeAccount = (row: View["summary"][number]) =>
  row.carried !== 0n || TRADE_ACCOUNTS.includes(row.name);
function Balances({ view, summary }: { view: View; summary: View["summary"] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-surface-2">
            <th className="p-2 text-left">科目</th>
            <th className={cell}>
              {view.cutoff.imported ? formatDate(view.cutoff.date) + " の残高" : "開始残高"}
            </th>
            <th className={cell}>引き継いだ取引</th>
            <th className={cell}>差額</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {summary.filter(isTradeAccount).map((row) => (
            <tr key={row.id}>
              <th className="p-2 text-left">{row.name}</th>
              <td className={cell}>{money(row.balance)}</td>
              <td className={cell}>{money(row.carried)}</td>
              <td className={cell + (row.difference < 0n ? " text-danger" : "")}>
                {money(row.difference)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Single({ view }: { view: View }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField label="取引先" htmlFor="partnerName" required>
        <Input id="partnerName" name="partnerName" required maxLength={200} />
      </FormField>
      <FormField label="科目" htmlFor="accountId" required>
        <Select id="accountId" name="accountId" required defaultValue="">
          <option value="">科目を選ぶ</option>
          {view.summary
            .filter((a) => a.isActive && a.balance > 0n)
            .map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
        </Select>
      </FormField>
      <FormField label="発生日" htmlFor="occurredOn" required>
        <Input id="occurredOn" name="occurredOn" required type="date" max={view.cutoff.date} />
      </FormField>
      <FormField label="期日" htmlFor="dueDate" required>
        <Input id="dueDate" name="dueDate" required type="date" />
      </FormField>
      <FormField label="金額（円）" htmlFor="amount" required>
        <Input id="amount" name="amount" required inputMode="numeric" />
      </FormField>
      <FormField label="請求番号" htmlFor="sourceNumber">
        <Input id="sourceNumber" name="sourceNumber" />
      </FormField>
      <FormField label="内容" htmlFor="title" required>
        <Input id="title" name="title" required />
      </FormField>
    </div>
  );
}

function Bulk() {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  return (
    <div className="grid gap-3">
      <FormField label="CSV" htmlFor="file">
        <Input
          id="file"
          type="file"
          accept=".csv,.tsv,text/csv"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            if (!file) return;
            void file
              .arrayBuffer()
              .then((data) => {
                const utf8 = new TextDecoder().decode(data);
                setText(utf8.includes("�") ? new TextDecoder("shift_jis").decode(data) : utf8);
                setError("");
              })
              .catch(() => setError("ファイルを読み込めませんでした"));
          }}
        />
      </FormField>
      <FormField label="表の貼り付け" htmlFor="table" required>
        <Textarea
          id="table"
          name="table"
          required
          rows={7}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="取引先,科目,発生日,期日,金額,内容,請求番号,向き"
        />
      </FormField>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function CarriedTrades({ view, readOnly }: { view: View; readOnly: boolean }) {
  const router = useRouter();
  const [mode, setMode] = useState<"single" | "bulk" | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [split, setSplit] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  function reset() {
    setMode(null);
    setReview(null);
    setError("");
    setNotice("");
  }
  function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setReview(null);
    const data = new FormData(event.currentTarget);
    start(async () => {
      try {
        const parsed = readRows(data, view.summary, mode === "bulk");
        const result = await previewCarriedTradesAction(parsed.rows);
        if (!result.ok) {
          setError(result.error);
          return;
        }
        const errors = [
          ...parsed.errors,
          ...result.data.errors.map((e) => ({ ...e, row: parsed.lines[e.row - 1]! })),
        ];
        setReview({ ...parsed, ...result.data, errors });
        setSplit(result.data.canSplit);
      } catch (e) {
        setError(e instanceof Error ? e.message : "表を確認してください");
      }
    });
  }
  function register() {
    if (!review || review.errors.length) return;
    setError("");
    start(async () => {
      const result = await registerCarriedTradesAction(review.rows, split);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      // One transition, so the notice appears together with the refreshed list.
      start(() => {
        reset();
        setNotice(`${result.data} 件を引き継ぎました`);
        router.refresh();
      });
    });
  }
  return (
    <div className="grid gap-5">
      <Balances view={view} summary={view.summary} />
      {notice && <p role="status">{notice}</p>}
      {!readOnly && !mode && (
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() => {
              reset();
              setMode("single");
            }}
          >
            取引を追加
          </Button>
          <Button
            onClick={() => {
              reset();
              setMode("bulk");
            }}
          >
            まとめて登録
          </Button>
        </div>
      )}
      {mode && (
        <section className="grid gap-3 rounded-card border border-border p-4">
          <form
            className={review && !review.errors.length ? "hidden" : "grid gap-3"}
            onSubmit={preview}
          >
            {mode === "single" ? <Single view={view} /> : <Bulk />}
            <div className="flex gap-2">
              <Button disabled={pending} onClick={reset}>
                閉じる
              </Button>
              <Button type="submit" variant="primary" disabled={pending}>
                登録内容を確認
              </Button>
            </div>
          </form>
          {error && (
            <p className="whitespace-pre-line text-danger" role="alert">
              {error}
            </p>
          )}
          {review && review.ignored.length > 0 && (
            <p className="text-sm">読み取らない列: {review.ignored.join("、")}</p>
          )}
          {review && review.errors.length > 0 && (
            <div role="alert" className="text-danger">
              {mode === "bulk" && (
                <p className="font-bold">
                  {new Set(review.errors.map((e) => e.row)).size} 行を直すと引き継げます
                </p>
              )}
              <ul>
                {review.errors.map((e, i) => (
                  <li key={i}>
                    {mode === "bulk" && `${e.row} 行目 `}
                    {e.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {review && !review.errors.length && (
            <>
              <h2 className="font-bold">登録内容の確認</h2>
              <p>
                {review.count} 件・合計 {money(review.total)}
                {review.newPartnerCount > 0 && `・新しい取引先 ${review.newPartnerCount} 件`}
                {review.missingNumbers > 0 && `・請求番号なし ${review.missingNumbers} 件`}
              </p>
              <Table label="引き継ぐ取引" minWidth={700}>
                <TableHead {...REVIEW_COLUMNS}>
                  <Th>取引先</Th>
                  <Th>内容</Th>
                  <Th>科目</Th>
                  <Th>発生日</Th>
                  <Th>期日</Th>
                  <Th align="right">金額（円）</Th>
                </TableHead>
                {review.rows.map((row, i) => (
                  <TableRow key={i} {...REVIEW_COLUMNS}>
                    <Td className="break-words">{row.partnerName}</Td>
                    <Td className="break-words">
                      {[row.sourceNumber, row.title].filter(Boolean).join(" ")}
                    </Td>
                    <Td>{view.summary.find((a) => a.id === row.accountId)?.name}</Td>
                    <Td label="発生日">{formatDate(row.occurredOn)}</Td>
                    <Td label="期日">{formatDate(row.dueDate)}</Td>
                    <Td align="right">{formatYenDisplay(row.amount)}</Td>
                  </TableRow>
                ))}
              </Table>
              <h3 className="font-bold">登録後の差額</h3>
              <Balances view={view} summary={review.summary} />
              {review.splitReason ? (
                <p>{review.splitReason}</p>
              ) : (
                review.canSplit && (
                  <Checkbox
                    label="開始残高を取引先ごとに分ける"
                    checked={split}
                    onChange={(e) => setSplit(e.target.checked)}
                    disabled={pending}
                  />
                )
              )}
              <div className="flex gap-2">
                <Button
                  disabled={pending}
                  onClick={() => {
                    setReview(null);
                    setError("");
                  }}
                >
                  入力を直す
                </Button>
                <Button variant="primary" disabled={pending} onClick={register}>
                  {review.count} 件を引き継ぐ
                </Button>
              </div>
            </>
          )}
        </section>
      )}
      <h2 className="font-bold">引き継いだ取引</h2>
      {view.trades.length === 0 ? (
        <EmptyState title="引き継いだ取引がありません" />
      ) : (
        <Table label="引き継いだ取引" minWidth={680}>
          <TableHead {...TRADE_COLUMNS}>
            <Th>内容</Th>
            <Th>取引先</Th>
            <Th>期日</Th>
            <Th align="right">金額（円）</Th>
            <Th align="right">残り（円）</Th>
          </TableHead>
          {view.trades.map((row) => (
            <TableRow key={row.id} {...TRADE_COLUMNS}>
              <Td className="break-words">
                <Link href={row.href} className="font-bold underline underline-offset-4">
                  {row.title}
                </Link>
              </Td>
              <Td className="break-words">{row.partnerName}</Td>
              <Td label="期日">{formatDate(row.dueDate)}</Td>
              <Td align="right" label="金額">
                {formatYenDisplay(row.amount)}
              </Td>
              <Td align="right" label="残り">
                {formatYenDisplay(row.balance)}
              </Td>
            </TableRow>
          ))}
        </Table>
      )}
    </div>
  );
}
