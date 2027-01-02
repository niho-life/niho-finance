import { contractChoices, listContracts, todayInJapan } from "@niho-finance/db";
import {
  CONTRACT_KIND_LABELS,
  CONTRACT_STATE_LABELS,
  type ContractKind,
  type ContractState,
} from "@niho-finance/db/contract-rules";
import type { Metadata } from "next";
import Link from "next/link";
import { AutoSubmitSelect } from "@/components/ui/auto-submit-select";
import { Button, ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField, Input } from "@/components/ui/form";
import { MoreMenu } from "@/components/ui/more-menu";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDate } from "@/lib/format";
import { contractAmount, contractsUrl, dayWithWeekday } from "./view";

export const metadata: Metadata = { title: "契約書" };

const COLUMNS = {
  columns: "minmax(0,2.4fr) minmax(0,1fr) minmax(0,1.3fr) minmax(0,1.3fr) minmax(0,0.9fr) 5.5rem",
  mobileColumns: "minmax(0,1fr) auto",
};
const MENU_ITEM = "flex min-h-11 items-center text-sm font-bold hover:text-primary-ink";

export default async function ContractsPage({ searchParams }: PageProps<"/contracts">) {
  const user = await selfServiceIdentity();
  const prisma = await db();
  const today = todayInJapan();
  const query = await searchParams;
  const text = (key: string) => (typeof query[key] === "string" ? query[key].trim() : "");
  const company = user.role === "owner" || user.role === "accountant";
  const q = text("q");
  const kind = text("kind") in CONTRACT_KIND_LABELS ? (text("kind") as ContractKind) : "";
  const state = text("state") in CONTRACT_STATE_LABELS ? (text("state") as ContractState) : "";
  const { assignees } = company ? await contractChoices(prisma) : { assignees: [] };
  const assigneeId =
    text("assigneeId") === "none" || assignees.some(({ id }) => id === text("assigneeId"))
      ? text("assigneeId")
      : "";
  const deleted = user.role === "owner" && text("deleted") === "yes";
  const filters = { q, kind, assigneeId, state };
  const filtered = Object.values(filters).some(Boolean);
  const rows = await listContracts(
    prisma,
    user,
    { ...Object.fromEntries(Object.entries(filters).filter(([, value]) => value)), deleted },
    today,
  );

  return (
    <>
      <PageHeader
        title={deleted ? "削除した契約" : "契約書"}
        {...(deleted ? { back: { href: "/contracts", label: "契約書" } } : {})}
        actions={
          company && !deleted ? (
            <>
              <ButtonLink href="/contracts/new" variant="primary" className="max-md:min-h-11">
                契約を登録
              </ButtonLink>
              <MoreMenu>
                <a
                  href={contractsUrl(filters).replace("/contracts", "/contracts/export")}
                  className={MENU_ITEM}
                >
                  CSV を書き出す
                </a>
                {user.role === "owner" ? (
                  <Link href="/contracts?deleted=yes" className={MENU_ITEM}>
                    削除した契約
                  </Link>
                ) : null}
              </MoreMenu>
            </>
          ) : null
        }
      />
      {company ? (
        <form
          key={contractsUrl({ ...filters, deleted: deleted ? "yes" : "" })}
          method="get"
          className="mb-4 flex flex-wrap items-end gap-3"
          aria-label="絞り込み"
        >
          {deleted ? <input type="hidden" name="deleted" value="yes" /> : null}
          <FormField label="検索" htmlFor="q">
            <Input
              id="q"
              name="q"
              type="search"
              defaultValue={q}
              placeholder="件名・相手"
              className="max-md:min-h-11"
            />
          </FormField>
          <FormField label="種類" htmlFor="kind">
            <AutoSubmitSelect id="kind" name="kind" defaultValue={kind} className="max-md:min-h-11">
              <option value="">すべて</option>
              {Object.entries(CONTRACT_KIND_LABELS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </AutoSubmitSelect>
          </FormField>
          <FormField label="担当" htmlFor="assigneeId">
            <AutoSubmitSelect
              id="assigneeId"
              name="assigneeId"
              defaultValue={assigneeId}
              className="max-md:min-h-11"
            >
              <option value="">すべて</option>
              <option value="none">なし</option>
              {assignees.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </AutoSubmitSelect>
          </FormField>
          <FormField label="状態" htmlFor="state">
            <AutoSubmitSelect
              id="state"
              name="state"
              defaultValue={state}
              className="max-md:min-h-11"
            >
              <option value="">終了を除く</option>
              {Object.entries(CONTRACT_STATE_LABELS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </AutoSubmitSelect>
          </FormField>
          <Button type="submit" className="max-md:min-h-11">
            検索
          </Button>
        </form>
      ) : null}
      {rows.length ? (
        <Table label="契約">
          <TableHead {...COLUMNS}>
            <Th>件名</Th>
            <Th>終わり</Th>
            <Th>期限</Th>
            <Th align="right">金額</Th>
            <Th>
              <span className="pl-4">担当</span>
            </Th>
            <Th>状態</Th>
          </TableHead>
          {rows.map((row) => (
            <TableRow key={row.id} {...COLUMNS} muted={row.state === "ended"}>
              <Td>
                <Link href={row.href} className="block break-words py-1 font-bold hover:underline">
                  {row.title}
                </Link>
                <span className="block break-words text-xs text-muted">{row.counterparty}</span>
              </Td>
              <Td sm="hide" className="num">
                {formatDate(row.periodEnd)}
              </Td>
              <Td className="num max-md:text-right">
                {row.deadline ? (
                  <span
                    className={row.state === "review" && row.deadline < today ? "text-danger" : ""}
                  >
                    {dayWithWeekday(row.deadline)}
                  </span>
                ) : (
                  "—"
                )}
                <span
                  className={`block text-xs md:hidden ${row.state === "review" ? "font-bold text-warn" : "text-muted"}`}
                >
                  {row.stateLabel}
                </span>
              </Td>
              <Td sm="hide" align="right">
                {contractAmount(row.amount, row.amountUnit)}
              </Td>
              <Td sm="hide" className="break-words pl-4">
                {row.assignee ?? "—"}
              </Td>
              <Td sm="hide" className={row.state === "review" ? "font-bold text-warn" : ""}>
                {row.stateLabel}
              </Td>
            </TableRow>
          ))}
        </Table>
      ) : (
        <EmptyState
          title={
            deleted
              ? filtered
                ? "条件に合う契約はありません"
                : "削除した契約はありません"
              : filtered
                ? "条件に合う契約はありません"
                : "表示する契約はありません"
          }
          action={
            filtered ? (
              <ButtonLink
                size="sm"
                href={deleted ? "/contracts?deleted=yes" : "/contracts"}
                className="max-md:min-h-11"
              >
                絞り込みを外す
              </ButtonLink>
            ) : null
          }
        />
      )}
    </>
  );
}
