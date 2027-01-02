import {
  getPrismaClient,
  contractExport,
  fromDbDateOrNull,
  todayInJapan,
  recordExport,
  CONTRACT_KIND_LABELS,
  CONTRACT_STATE_LABELS,
  CONTRACT_RENEWAL_LABELS,
  CONTRACT_AMOUNT_UNIT_LABELS,
  type ContractQuery,
  type ContractRenewal,
} from "@niho-finance/db";
import { CSV_CONTENT_TYPES, toCsv } from "@niho-finance/ledger";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { textResponse } from "@/lib/pdf/download";

export async function GET(request: Request) {
  const denied = await authorizeRoute("accountant", { registerFirstOwner: false });
  if (denied) return denied;
  const user = await selfServiceIdentity();
  const db = getPrismaClient();
  const params = new URL(request.url).searchParams;
  const kind = params.get("kind");
  const state = params.get("state");
  if (
    (kind && !Object.hasOwn(CONTRACT_KIND_LABELS, kind)) ||
    (state && !Object.hasOwn(CONTRACT_STATE_LABELS, state))
  )
    return new Response(null, { status: 400 });
  const query: ContractQuery = { deleted: params.get("deleted") === "1" };
  if (kind) query.kind = kind as NonNullable<ContractQuery["kind"]>;
  if (state) query.state = state as NonNullable<ContractQuery["state"]>;
  for (const key of ["q", "partnerId", "assigneeId"] as const) {
    const value = params.get(key);
    if (value) query[key] = value;
  }
  const data = await contractExport(db, user, query, todayInJapan());
  if (!data) return new Response(null, { status: 404 });
  const rows = [
    [
      "件名",
      "相手",
      "種類",
      "締結日",
      "始まり",
      "終わり",
      "更新",
      "期限",
      "金額",
      "単位",
      "担当",
      "状態",
      "原本の場所",
    ],
    ...data.map(({ row, source }) => [
      row.title,
      row.counterparty,
      row.kindLabel,
      fromDbDateOrNull(source.agreedOn) ?? "",
      fromDbDateOrNull(source.startsOn) ?? "",
      fromDbDateOrNull(source.endsOn) ?? "",
      CONTRACT_RENEWAL_LABELS[source.renewal as ContractRenewal] ?? "",
      row.deadline ?? "",
      row.amount?.toString() ?? "",
      row.amountUnit ? CONTRACT_AMOUNT_UNIT_LABELS[row.amountUnit] : "",
      row.assignee ?? "",
      row.stateLabel,
      source.originalPlace ?? "",
    ]),
  ];
  const csv = toCsv(rows);
  await recordExport(
    db,
    { kind: "contracts", format: "csv", encoding: "utf8", count: data.length },
    { actor: user.email },
  );
  return textResponse(csv, "contracts.csv", CSV_CONTENT_TYPES.utf8);
}
