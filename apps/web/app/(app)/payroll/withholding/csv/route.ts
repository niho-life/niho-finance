import { loadWithholdingSlipValues } from "@niho-finance/db";
import { WITHHOLDING_SLIP_LABELS } from "@niho-finance/payroll";
import { authorizeRoute } from "@/lib/authz";
import { db } from "@/lib/data";
import { downloadResponse } from "@/lib/pdf/download";

export async function GET(request: Request) {
  const denied = await authorizeRoute("accountant");
  if (denied) return denied;
  const period = new URL(request.url).searchParams.get("period") ?? "";
  const values = await loadWithholdingSlipValues(await db(), period);
  if (!values?.hasPayments) return new Response("対象期間の支払が見つかりません", { status: 404 });
  const { rows, other, judicial, totals, carry } = values;
  const label = values.period.special ? "給与所得等・納期特例分" : "給与所得等・一般分";
  const output = [
    [
      "様式",
      "納期等の区分",
      "区分",
      "初回支払日",
      "最終支払日",
      "人員",
      "支給額",
      "税額",
      "参考総支給額",
    ],
    ...rows.map((row) => [
      label,
      period,
      WITHHOLDING_SLIP_LABELS[row.kind],
      row.first,
      row.last,
      row.headcount,
      row.pay,
      row.tax,
      row.gross,
    ]),
    ...(judicial.headcount
      ? [
          [
            label,
            period,
            "摘要（司）",
            judicial.first,
            judicial.last,
            judicial.headcount,
            judicial.pay,
            judicial.tax,
            "",
          ],
        ]
      : []),
    [label, period, "年末調整による不足税額", "", "", "", "", totals.shortage, ""],
    [label, period, "年末調整による超過税額（当期に充当）", "", "", "", "", totals.applied, ""],
    [label, period, "翌期への繰越額", "", "", "", "", carry, ""],
    [label, period, "本税・合計額", "", "", "", "", totals.taxDue, ""],
    ...(other.headcount
      ? [
          [
            "報酬・料金等",
            period,
            WITHHOLDING_SLIP_LABELS.other,
            "",
            other.last,
            other.headcount,
            other.pay,
            other.tax,
            other.gross,
          ],
        ]
      : []),
  ];
  const csv = output
    .map((row) =>
      row.map((value) => '"' + String(value ?? "").replaceAll('"', '""') + '"').join(","),
    )
    .join("\r\n");
  return downloadResponse("\uFEFF" + csv + "\r\n", {
    contentType: "text/csv; charset=utf-8",
    fileName: `withholding-${period}.csv`,
    utf8FileName: `源泉所得税納付書-${period}.csv`,
  });
}
