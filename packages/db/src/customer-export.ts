// Requires features: customers
import { toCsv } from "@niho-finance/ledger";
import type { Db } from "./audit";
import { visibleCustomer, active, openDeal, pending, userName } from "./customers";
import {
  CUSTOMER_KIND_LABELS,
  CUSTOMER_RECORD_KIND_LABELS,
  DEAL_LOSS_REASON_LABELS,
  DEAL_STAGE_KIND_LABELS,
} from "./customer-schemas";
import { fromDbDateOrNull, todayInJapan } from "./dates";
import { userDisplayName } from "./users";
import { customerValues } from "./customer-own";
import { safe } from "./csv-safe";

const name = (user: { name: string | null; email: string } | null) =>
  user ? safe(userDisplayName(user)) : null;
const time = (date: Date) =>
  new Date(date.getTime() + 9 * 3600000).toISOString().slice(0, 19).replace("T", " ");
export const customerExportKinds = {
  customers: "customers",
  records: "customer-records",
  deals: "deals",
} as const;
export async function customerExport(
  db: Db,
  kind: keyof typeof customerExportKinds,
  fields: readonly {
    key: string;
    label: string;
    display: (value: string | boolean | undefined) => string;
  }[] = [],
) {
  const headers = fields.map((f) => safe(f.label));
  async function columns(target: "customer" | "deal", ids: string[]) {
    const values = fields.length ? await customerValues(db, target, ids) : null;
    return (id: string) => fields.map((f) => safe(f.display(values?.get(id)?.[f.key])));
  }
  if (kind === "records") {
    const records = await db.customerRecord.findMany({
      where: { ...active, customer: visibleCustomer },
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
      include: {
        customer: { select: { name: true } },
        contact: { select: { name: true, deletedAt: true } },
        deal: { select: { title: true, deletedAt: true } },
        createdBy: userName,
        integration: { select: { name: true } },
      },
    });
    return {
      count: records.length,
      csv: toCsv([
        ["対応した日", "顧客名", "氏名", "種別", "対応の内容", "案件", "記入者"],
        ...records.map((r) => [
          time(r.occurredAt),
          safe(r.customer.name),
          r.contact?.deletedAt ? null : safe(r.contact?.name),
          CUSTOMER_RECORD_KIND_LABELS[r.kind],
          safe(r.content),
          r.deal?.deletedAt ? null : safe(r.deal?.title),
          name(r.createdBy) ?? safe(r.integration?.name),
        ]),
      ]),
    };
  }
  if (kind === "deals") {
    const deals = await db.deal.findMany({
      where: { ...active, customer: visibleCustomer },
      orderBy: { id: "desc" },
      include: { customer: { select: { name: true } }, stage: true, assignee: userName },
    });
    const extra = await columns(
      "deal",
      deals.map((d) => d.id),
    );
    return {
      count: deals.length,
      csv: toCsv([
        [
          "件名",
          "顧客名",
          "フェーズ",
          "状況",
          "見込み金額（税抜）",
          "受注予定日",
          "決まった日",
          "失注の理由",
          "失注の補足",
          "担当",
          "メモ",
          "追加日",
          ...headers,
        ],
        ...deals.map((d) => [
          safe(d.title),
          safe(d.customer.name),
          safe(d.stage.name),
          DEAL_STAGE_KIND_LABELS[d.stage.kind],
          d.amount,
          fromDbDateOrNull(d.expectedOn),
          fromDbDateOrNull(d.closedOn),
          d.lossReason ? DEAL_LOSS_REASON_LABELS[d.lossReason] : null,
          safe(d.lossNote),
          name(d.assignee),
          safe(d.memo),
          todayInJapan(d.createdAt),
          ...extra(d.id),
        ]),
      ]),
    };
  }
  const [customers, last, next, open] = await Promise.all([
    db.customer.findMany({
      where: visibleCustomer,
      orderBy: { id: "asc" },
      include: { assignee: userName, contacts: { where: active, orderBy: { id: "asc" } } },
    }),
    db.customerRecord.groupBy({ by: ["customerId"], where: active, _max: { occurredAt: true } }),
    db.customerTask.groupBy({ by: ["customerId"], where: pending, _min: { dueOn: true } }),
    db.deal.groupBy({ by: ["customerId"], where: openDeal, _count: { _all: true } }),
  ]);
  const lastById = new Map(last.map((r) => [r.customerId, r._max.occurredAt]));
  const nextById = new Map(next.map((r) => [r.customerId, r._min.dueOn]));
  const openById = new Map(open.map((r) => [r.customerId, r._count._all]));
  const extra = await columns(
    "customer",
    customers.map((c) => c.id),
  );
  const rows = customers.flatMap((c) => {
    const date = lastById.get(c.id);
    return (c.contacts.length ? c.contacts : [null]).map((person) => [
      CUSTOMER_KIND_LABELS[c.kind],
      safe(c.name),
      safe(c.nameKana),
      safe(c.phone),
      safe(c.mobile),
      safe(c.email),
      safe(c.address),
      safe(c.source),
      safe(c.memo),
      name(c.assignee),
      safe(person?.name),
      safe(person?.nameKana),
      safe(person?.role),
      safe(person?.phone),
      safe(person?.mobile),
      safe(person?.email),
      todayInJapan(c.createdAt),
      date ? time(date) : null,
      fromDbDateOrNull(nextById.get(c.id) ?? null),
      openById.get(c.id) ?? 0,
      ...extra(c.id),
    ]);
  });
  return {
    count: rows.length,
    csv: toCsv([
      [
        "区分",
        "顧客名",
        "顧客名のふりがな",
        "電話",
        "携帯",
        "メール",
        "住所",
        "きっかけ",
        "メモ",
        "担当",
        "氏名",
        "氏名のふりがな",
        "部署・役職",
        "連絡先の電話",
        "連絡先の携帯",
        "連絡先のメール",
        "追加日",
        "最後の対応",
        "次の予定",
        "進行中の案件（件数）",
        ...headers,
      ],
      ...rows,
    ]),
  };
}
