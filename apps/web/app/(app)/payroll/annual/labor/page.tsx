import {
  listEmployeeAbsences,
  todayInJapan,
  workerRosterFields,
  workerWageLedger,
} from "@niho-finance/db";
import { dateParts, displayDate, type CalendarDate } from "@niho-finance/ledger";
import { ABSENCE_LABELS } from "@niho-finance/payroll";
import Link from "next/link";
import { Button, ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/form";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { actor } from "@/lib/actor";
import { requirePageRole, authorize } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatYenDisplay } from "@/lib/format";
import { PayrollHeader } from "../../_components/payroll-header";
import { LaborEditor } from "./editor";

const COLUMNS = {
  columns: "minmax(0,1.4fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1.5fr)",
};
const rosterFields = [
  { name: "sex", label: "性別" },
  { name: "history", label: "履歴" },
  { name: "work", label: "従事する業務" },
  { name: "address", label: "住所" },
  { name: "leavingReason", label: "退職の事由" },
] as const;
const dates = (from: CalendarDate | null, to: CalendarDate | null) =>
  from && to ? `${displayDate(from)} – ${displayDate(to)}` : "要確認";
const download = (id: string, kind: string, query: string, format: "pdf" | "csv") =>
  `/payroll/annual/labor/${id}/export?kind=${kind}&format=${format}&${query}`;

function Downloads({ id, kind, query }: { id: string; kind: string; query: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      <ButtonLink size="sm" href={download(id, kind, query, "pdf")}>
        PDF で保存
      </ButtonLink>
      <ButtonLink size="sm" href={download(id, kind, query, "csv")}>
        CSV を書き出す
      </ButtonLink>
    </div>
  );
}

export default async function LaborRegistersPage({
  searchParams,
}: PageProps<"/payroll/annual/labor">) {
  await requirePageRole("payroll");
  await authorize("payroll", { registerFirstOwner: false });
  const query = await searchParams;
  const now = dateParts(todayInJapan()).year;
  const year =
    typeof query.year === "string" && /^[2-9]\d{3}$/.test(query.year) ? Number(query.year) : now;
  const prisma = await db();
  const employees = await prisma.employee.findMany({
    where: { payrollReady: true, kind: "employee" },
    orderBy: [{ hiredOn: "asc" }, { id: "asc" }],
    select: { id: true, name: true, leftOn: true, employmentInsured: true },
  });
  const employee = employees.find(({ id }) => id === query.employee) ?? employees[0];
  const view = query.view === "roster" ? "roster" : "wages";
  const selected = employee
    ? new URLSearchParams({ employee: employee.id, year: String(year) })
    : null;
  const [ledger, roster, absences] = employee
    ? await Promise.all([
        view === "wages" ? workerWageLedger(prisma, employee.id, year) : null,
        view === "roster" ? workerRosterFields(prisma, employee.id, await actor(), "view") : null,
        view === "wages" && employee.employmentInsured
          ? listEmployeeAbsences(prisma, employee.id)
          : [],
      ])
    : ([null, null, []] as const);

  return (
    <>
      <PayrollHeader
        title="労働関係帳簿"
        section="annual"
        back={{ href: "/payroll/annual", label: "年次" }}
      />
      {employee && selected ? (
        <>
          <nav
            className="mb-4 flex flex-wrap gap-4 border-b border-border pb-2"
            aria-label="労働関係帳簿"
          >
            <Link
              className="text-sm font-semibold aria-[current=page]:text-primary"
              aria-current={view === "wages" ? "page" : undefined}
              href={`?view=wages&${selected}`}
            >
              賃金台帳
            </Link>
            <Link
              className="text-sm font-semibold aria-[current=page]:text-primary"
              aria-current={view === "roster" ? "page" : undefined}
              href={`?view=roster&${selected}`}
              prefetch={false}
            >
              労働者名簿
            </Link>
          </nav>
          <form method="get" className="mb-4 flex flex-wrap items-end gap-2">
            <input type="hidden" name="view" value={view} />
            <label className="min-w-0 text-sm font-semibold">
              従業員
              <Select name="employee" defaultValue={employee.id}>
                {employees.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </Select>
            </label>
            <label className="text-sm font-semibold">
              年
              <input
                className="control"
                type="number"
                name="year"
                min="2000"
                max="9999"
                defaultValue={year}
              />
            </label>
            <Button size="sm" type="submit">
              表示
            </Button>
          </form>
          {roster ? (
            <>
              <dl className="mb-4 grid gap-2 rounded-card border border-border p-3 text-sm sm:grid-cols-2">
                {[
                  ["氏名", roster.name],
                  ["生年月日", displayDate(roster.birthDate)],
                  ["雇入れ日", roster.hiredOn ? displayDate(roster.hiredOn) : null],
                  ["退職日", roster.leftOn ? displayDate(roster.leftOn) : null],
                  ...rosterFields.map(({ name, label }) => [
                    label,
                    name === "address" ? roster.address : roster.details[name],
                  ]),
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-muted">{label}</dt>
                    <dd className="break-words">{value || "—"}</dd>
                  </div>
                ))}
              </dl>
              <div className="flex flex-wrap gap-2">
                <Downloads id={employee.id} kind="roster" query="" />
                <LaborEditor
                  id={employee.id}
                  requested={roster.separationRequested}
                  fields={rosterFields.map((field) => ({
                    ...field,
                    value: roster.details[field.name] ?? "",
                  }))}
                />
              </div>
            </>
          ) : null}
          {ledger ? (
            <>
              {ledger.rows.length ? (
                <>
                  <div className="mb-3">
                    <Downloads id={employee.id} kind="wages" query={`year=${year}`} />
                  </div>
                  <Table label="賃金台帳">
                    <TableHead {...COLUMNS}>
                      <Th>期間</Th>
                      <Th align="right">支給額</Th>
                      <Th align="right">控除額</Th>
                      <Th align="right">差引支給</Th>
                      <Th>操作</Th>
                    </TableHead>
                    {ledger.rows.map((row, index) => (
                      <TableRow key={index} {...COLUMNS}>
                        <Td sm="full">
                          <strong>
                            {row.type} {row.month}
                          </strong>
                          <span className="block text-xs text-muted">
                            {row.kind === "monthly"
                              ? dates(row.from, row.through)
                              : displayDate(row.date)}
                          </span>
                        </Td>
                        <Td align="right" label="支給額">
                          {formatYenDisplay(row.gross)}
                        </Td>
                        <Td align="right" label="控除額">
                          {formatYenDisplay(row.deduction)}
                        </Td>
                        <Td align="right" label="差引支給">
                          {formatYenDisplay(row.net)}
                        </Td>
                        <Td sm="full">
                          {"prior" in row ? (
                            <ButtonLink
                              variant="ghost"
                              size="sm"
                              href={`/payroll/settings/prior-pay?employee=${encodeURIComponent(employee.id)}`}
                            >
                              導入前の給与を開く
                            </ButtonLink>
                          ) : row.kind === "monthly" ? (
                            <LaborEditor
                              id={employee.id}
                              month={row.month}
                              fields={[
                                {
                                  name: "startsOn",
                                  label: "賃金計算の開始日",
                                  type: "date",
                                  value: row.from ?? "",
                                  required: true,
                                },
                                {
                                  name: "endsOn",
                                  label: "賃金計算の終了日",
                                  type: "date",
                                  value: row.through ?? "",
                                  required: true,
                                },
                                {
                                  name: "basisDays",
                                  label: "賃金支払基礎日数",
                                  type: "number",
                                  value: String(row.basisDays ?? ""),
                                  required: true,
                                },
                                {
                                  name: "basisMinutes",
                                  label: "賃金支払基礎時間（分）",
                                  type: "number",
                                  value: String(row.basisMinutes ?? ""),
                                },
                                {
                                  name: "workMinutes",
                                  label:
                                    row.workMinutes === null && row.suggestedWorkMinutes !== null
                                      ? "労働時間（分・取込値）"
                                      : "労働時間（分）",
                                  type: "number",
                                  value: String(row.workMinutes ?? row.suggestedWorkMinutes ?? ""),
                                },
                              ]}
                            />
                          ) : null}
                        </Td>
                      </TableRow>
                    ))}
                    <TableRow {...COLUMNS}>
                      <Td sm="full">合計</Td>
                      <Td align="right">{formatYenDisplay(ledger.totals.gross)}</Td>
                      <Td align="right">{formatYenDisplay(ledger.totals.deduction)}</Td>
                      <Td align="right">{formatYenDisplay(ledger.totals.net)}</Td>
                      <Td />
                    </TableRow>
                  </Table>
                </>
              ) : (
                <EmptyState title="この年の確定給与がありません" />
              )}
              {employee.employmentInsured &&
              (employee.leftOn || absences.some(({ kind }) => kind !== "caregiving")) ? (
                <section className="mt-6 grid gap-3" aria-label="賃金証明">
                  <h2 className="font-semibold">賃金証明</h2>
                  {employee.leftOn ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border py-2">
                      <span>離職証明書の賃金欄</span>
                      <Downloads id={employee.id} kind="separation" query="" />
                    </div>
                  ) : null}
                  {absences
                    .filter(({ kind }) => kind !== "caregiving")
                    .map((absence) => (
                      <div
                        key={absence.id}
                        className="flex flex-wrap items-center justify-between gap-2 border-t border-border py-2"
                      >
                        <span>
                          休業開始時賃金月額証明書 · {ABSENCE_LABELS[absence.kind]} ·{" "}
                          {displayDate(absence.from)}
                        </span>
                        <Downloads id={employee.id} kind="leave" query={`absence=${absence.id}`} />
                      </div>
                    ))}
                </section>
              ) : null}
            </>
          ) : null}
        </>
      ) : (
        <EmptyState title="労働者が登録されていません" />
      )}
    </>
  );
}
