// Requires features: customers
import { addMonthsClamped, type CalendarDate } from "@niho-finance/ledger";
import type { Db } from "./audit";
import { fromDbDate, fromDbDateOrNull, todayInJapan } from "./dates";
import { features } from "./features";
import { Prisma } from "./prisma";

export type DealMonthFilters = {
  kind?: "open" | "hold" | "won";
  assigneeId?: string;
  today?: CalendarDate;
};

type Totals = { count: number; totalAmount: bigint; unknownCount: number };
type StageTotal = Totals & { id: string; name: string };
type Card = {
  id: string;
  revision: number;
  title: string;
  customerId: string;
  customerName: string;
  erased: boolean;
  amount: bigint | null;
  date: CalendarDate | null;
  delivery: boolean;
  assignee: { id: string; name: string | null; email: string } | null;
  stageId: string;
  stageName: string;
  nextTask: { dueOn: CalendarDate; content: string } | null;
};
export type DealMonthColumn = Totals & {
  label: string;
  month: string | null;
  stages: StageTotal[];
  deals: Card[];
};

type Row = {
  bucket: number;
  stageId: string;
  stageName: string;
  id: string;
  revision: number;
  title: string;
  customerId: string;
  customerName: string;
  erased: boolean;
  amount: bigint | null;
  expectedOn: Date | null;
  dueOn: Date | null;
  closedOn: Date | null;
  date: Date | null;
  assigneeName: string | null;
  assigneeId: string | null;
  assigneeEmail: string | null;
  taskDate: Date | null;
  taskContent: string | null;
  count: number;
  total: string;
  unknownCount: number;
  visible: boolean;
  position: number;
};

function monthColumns(today: CalendarDate): DealMonthColumn[] {
  const months = Array.from({ length: 6 }, (_, i) => addMonthsClamped(today, i).slice(0, 7));
  return [
    { label: "過ぎている", month: null },
    ...months.map((month) => ({ label: month.replace("-", "/"), month })),
    { label: "それより先", month: null },
    { label: "時期が未定", month: "" },
  ].map((column) => ({
    ...column,
    count: 0,
    totalAmount: 0n,
    unknownCount: 0,
    stages: [],
    deals: [],
  }));
}

// Both readers use the same ordered boundaries. A null month is a read-only column.
async function readMonths(db: Db, filters: DealMonthFilters, limit?: number) {
  const { kind = "open", assigneeId, today = todayInJapan() } = filters;
  const columns = monthColumns(today);
  const plan =
    kind === "won" ? await features.find((f) => f.dealDueDate)?.dealDueDate?.(db) : undefined;
  const dueOn = plan?.date ?? Prisma.sql`NULL::date`;
  const date =
    kind === "won" ? Prisma.sql`COALESCE(${dueOn}, d.closed_on)` : Prisma.sql`d.expected_on`;
  const boundaries = columns.flatMap(({ month }, index) =>
    month ? [Prisma.sql`WHEN date < ${month + "-01"}::date THEN ${index - 1}::int`] : [],
  );
  const end = addMonthsClamped(today, 6).slice(0, 7) + "-01";
  const rows = await db.$queryRaw<Row[]>`
    WITH deals AS (
      SELECT d.id, d.revision, d.title, d.amount, d.customer_id, c.name AS customer_name,
        c.erased_at IS NOT NULL AS erased, d.assignee_id, s.id AS stage_id, s.name AS stage_name,
        s.position, d.expected_on, d.closed_on, ${dueOn} AS due_on, ${date} AS date
      FROM deal d
      JOIN customer c ON c.id = d.customer_id AND c.deleted_at IS NULL
      JOIN deal_stage s ON s.id = d.stage_id
      ${plan?.join ?? Prisma.empty}
      WHERE d.deleted_at IS NULL AND s.kind = ${kind}::deal_stage_kind
        ${assigneeId ? Prisma.sql`AND d.assignee_id = ${assigneeId}` : Prisma.empty}
        ${limit === undefined ? Prisma.sql`AND c.erased_at IS NULL` : Prisma.empty}
    ), bucketed AS (
      SELECT *, CASE WHEN date IS NULL THEN 8
        ${Prisma.join(boundaries, " ")}
        WHEN date < ${end}::date THEN 6 ELSE 7 END AS bucket
      FROM deals
    ), ranked AS (
      -- Keep the first row of every stage for its totals even when its cards are beyond the limit.
      SELECT *, row_number() OVER (PARTITION BY bucket ORDER BY date, id) AS rank,
        row_number() OVER (PARTITION BY bucket, stage_id ORDER BY date, id) AS stage_rank,
        count(*) OVER stage_group AS count,
        count(*) FILTER (WHERE amount IS NULL) OVER stage_group AS unknown_count,
        coalesce(sum(amount) OVER stage_group, 0)::text AS total
      FROM bucketed
      WINDOW stage_group AS (PARTITION BY bucket, stage_id)
    )
    SELECT r.bucket, r.position, r.id, r.revision, r.title, r.amount, r.customer_id AS "customerId",
      r.customer_name AS "customerName", r.erased, r.stage_id AS "stageId", r.stage_name AS "stageName",
      r.expected_on AS "expectedOn", r.due_on AS "dueOn", r.closed_on AS "closedOn", r.date,
      u.id AS "assigneeId", u.name AS "assigneeName", u.email AS "assigneeEmail",
      r.count::int, r.total, r.unknown_count::int AS "unknownCount",
      ${limit === undefined ? Prisma.sql`true` : Prisma.sql`r.rank <= ${limit}`} AS visible,
      ${limit === undefined ? Prisma.sql`NULL AS "taskDate", NULL AS "taskContent"` : Prisma.sql`t.due_on AS "taskDate", t.content AS "taskContent"`}
    FROM ranked r
    LEFT JOIN app_user u ON u.id = r.assignee_id
    ${
      limit === undefined
        ? Prisma.empty
        : Prisma.sql`LEFT JOIN LATERAL (
      SELECT due_on, content FROM customer_task
      WHERE customer_id = r.customer_id AND (deal_id = r.id OR deal_id IS NULL)
        AND deleted_at IS NULL AND done_at IS NULL
      ORDER BY due_on, deal_id NULLS LAST, id LIMIT 1
    ) t ON r.rank <= ${limit}
    WHERE r.rank <= ${limit} OR r.stage_rank = 1`
    }
    ORDER BY r.bucket, r.date, r.id
  `;
  return { columns, rows };
}

export async function listDealsByMonth(
  db: Db,
  filters: DealMonthFilters & { limit?: number } = {},
) {
  const limit = filters.limit ?? 50;
  const { columns, rows } = await readMonths(db, filters, limit);
  const positions = new Map(rows.map((row) => [row.stageId, row.position]));
  for (const row of rows) {
    const column = columns[row.bucket]!;
    if (!column.stages.some((s) => s.id === row.stageId)) {
      const totalAmount = BigInt(row.total);
      column.stages.push({
        id: row.stageId,
        name: row.stageName,
        count: row.count,
        totalAmount,
        unknownCount: row.unknownCount,
      });
      column.count += row.count;
      column.totalAmount += totalAmount;
      column.unknownCount += row.unknownCount;
    }
    if (!row.visible) continue;
    column.deals.push({
      id: row.id,
      revision: row.revision,
      title: row.title,
      customerId: row.customerId,
      customerName: row.customerName,
      erased: row.erased,
      amount: row.amount,
      date: fromDbDateOrNull(row.date),
      delivery: !!row.dueOn,
      assignee: row.assigneeId
        ? { id: row.assigneeId, name: row.assigneeName, email: row.assigneeEmail! }
        : null,
      stageId: row.stageId,
      stageName: row.stageName,
      nextTask: row.taskDate
        ? { dueOn: fromDbDate(row.taskDate), content: row.taskContent! }
        : null,
    });
  }
  for (const column of columns)
    column.stages.sort((a, b) => positions.get(a.id)! - positions.get(b.id)!);
  return columns.filter((column) => column.month !== null || column.count);
}

export async function exportDealMonths(db: Db, filters: DealMonthFilters) {
  const { columns, rows } = await readMonths(db, filters);
  return rows.map((row) => ({
    ...row,
    month: columns[row.bucket]!.label,
    assignee: row.assigneeEmail ? { name: row.assigneeName, email: row.assigneeEmail } : null,
  }));
}
