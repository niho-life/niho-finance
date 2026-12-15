import { getPrismaClient, loadPayrollFilings, recordExport } from "@niho-finance/db";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { plainResponse } from "../../../statements/_lib/route-helpers";

function cell(value: string | bigint | null) {
  const text = String(value ?? "");
  const safe = /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export async function GET(request: Request) {
  const denied = await authorizeRoute("accountant");
  if (denied) return denied;
  const url = new URL(request.url);
  const value = url.searchParams.get("year");
  const kind = url.searchParams.get("kind");
  if (!value || !/^[2-9]\d{3}$/.test(value) || (kind !== "assessment" && kind !== "labor")) {
    return plainResponse("届出の年と書類を選んでください。", 404);
  }
  const year = Number(value);
  const prisma = getPrismaClient();
  const data = await loadPayrollFilings(prisma, year);
  if (!data.juneReady) return plainResponse("6 月の支給を確定すると書き出せます。", 409);
  const rows =
    kind === "assessment"
      ? [
          [
            "氏名",
            "4月の報酬",
            "5月の報酬",
            "6月の報酬",
            "平均報酬",
            "健保の標準報酬月額",
            "厚年の標準報酬月額",
            "支払基礎日数",
          ],
          ...data.review.map((row) => [
            row.name,
            ...[4, 5, 6].map(
              (month) =>
                row.months.find((entry) => entry.month === `${year}-0${month}`)?.total ?? null,
            ),
            row.average,
            row.currentHealth === 0n ? null : (row.grade?.health.smr ?? null),
            row.currentPension === 0n ? null : (row.grade?.pension.smr ?? null),
            [4, 5, 6]
              .map(
                (month) =>
                  row.months.find((entry) => entry.month === `${year}-0${month}`)?.baseDays ??
                  "要確認",
              )
              .join(" / "),
          ]),
        ]
      : [
          ["氏名", "労災保険対象賃金", "雇用保険対象賃金"],
          ...data.labor.map(({ name, pay, employment }) => [name, pay, employment]),
        ];
  const filename =
    kind === "assessment" ? `算定基礎届_${year}.csv` : `労働保険_年度更新_${year}.csv`;
  await recordExport(
    prisma,
    {
      kind: "payroll-filings",
      format: "csv",
      from: `${year - 1}-04-01`,
      to: `${year}-06-30`,
    },
    { actor: await actor() },
  );
  return new Response("\uFEFF" + rows.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n", {
    headers: {
      "content-type": "text/csv;charset=utf-8",
      "cache-control": "no-store",
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    },
  });
}
