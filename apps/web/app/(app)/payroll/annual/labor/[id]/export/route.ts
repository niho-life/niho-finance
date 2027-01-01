import {
  appendAuditLog,
  fromDbDate,
  getPrismaClient,
  listEmployeeAbsences,
  wageCertificateFor,
  workerRosterFields,
  workerWageLedger,
} from "@niho-finance/db";
import type { YearMonth } from "@niho-finance/payroll";
import { addDays } from "@niho-finance/ledger";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { downloadResponse, pdfResponse } from "@/lib/pdf/download";
import { laborPdf } from "./pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const csvCell = (value: string) =>
  `"${(/^[\s]*[=+@-]/.test(value) ? "'" + value : value).replaceAll('"', '""')}"`;
const text = (value: string | bigint | number | null | undefined) => String(value ?? "要確認");

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await authorizeRoute("payroll");
  if (denied) return denied;
  const { id } = await params;
  const { searchParams } = new URL(request.url);
  const format = searchParams.get("format");
  const kind = searchParams.get("kind");
  if (
    (format !== "csv" && format !== "pdf") ||
    !["wages", "roster", "separation", "leave"].includes(kind ?? "")
  )
    return new Response("書類を選び直してください", { status: 404 });
  const prisma = getPrismaClient();
  const employee = await prisma.employee.findFirst({
    where: { payrollReady: true, id, kind: "employee" },
  });
  if (!employee) return new Response("労働者が見つかりません", { status: 404 });
  const by = await actor();
  let data;
  if (kind === "roster") {
    const roster = await workerRosterFields(prisma, id, by, "export");
    data = {
      title: "労働者名簿",
      name: employee.name,
      period: "",
      headers: ["項目", "記録"],
      rows: [
        ["氏名", roster.name],
        ["生年月日", roster.birthDate],
        ["性別", roster.details.sex ?? ""],
        ["住所", roster.address],
        ["履歴", roster.details.history ?? ""],
        ["従事する業務", roster.details.work ?? ""],
        ["雇入れ日", roster.hiredOn ?? ""],
        ["退職日", roster.leftOn ?? ""],
        ["退職の事由", roster.details.leavingReason ?? ""],
      ],
    };
  } else if (kind === "wages") {
    const value = searchParams.get("year");
    if (!value || !/^[2-9]\d{3}$/.test(value))
      return new Response("年を選び直してください", { status: 404 });
    const { rows, totals } = await workerWageLedger(prisma, id, Number(value));
    const showTax = rows.some((row) => row.taxableCommute > 0n);
    const headers = [
      "支給月",
      "支払日",
      "種類",
      "賃金計算開始日",
      "賃金計算終了日",
      "労働日数",
      "労働時間（分）",
      "時間外（分）",
      "休日（分）",
      "深夜（分）",
      "基本給",
      "手当",
      "控除項目",
      "通勤手当",
      ...(showTax ? ["通勤手当の課税分", "課税支給"] : []),
      "社会保険料",
      "雇用保険料",
      "源泉所得税",
      "住民税",
      "年末調整の精算",
      "支給額",
      "控除額",
      "差引支給額",
    ];
    data = {
      title: "賃金台帳",
      name: employee.name,
      period: `${value}年`,
      headers,
      rows: [
        ...rows.map((row) =>
          [
            row.month,
            row.date,
            row.type,
            row.from,
            row.through,
            row.workDays,
            row.workMinutes,
            row.overtime,
            row.holiday,
            row.night,
            row.base,
            row.allowances,
            row.deductionItems,
            row.commute,
            ...(showTax ? [row.taxableCommute, row.taxablePay] : []),
            row.social,
            row.employment,
            row.incomeTax,
            row.residentTax,
            row.settlement,
            row.gross,
            row.deduction,
            row.net,
          ].map(text),
        ),
        [
          "合計",
          ...Array<string>(showTax ? 20 : 18).fill(""),
          String(totals.gross),
          String(totals.deduction),
          String(totals.net),
        ],
      ],
    };
  } else {
    if (!employee.employmentInsured)
      return new Response("雇用保険の加入状況を確かめてください", { status: 409 });
    const leave = kind === "leave" ? await listEmployeeAbsences(prisma, id) : [];
    const selected = leave.find(
      (row) => row.id === searchParams.get("absence") && row.kind !== "caregiving",
    );
    const previousMaternity =
      selected?.kind === "childcare"
        ? leave.find((row) => row.kind === "maternity" && addDays(row.through, 1) === selected.from)
        : null;
    const cutoff =
      kind === "separation" && employee.leftOn
        ? fromDbDate(employee.leftOn)
        : selected
          ? addDays(previousMaternity?.from ?? selected.from, -1)
          : null;
    if (!cutoff) return new Response("退職日または休業を選び直してください", { status: 404 });
    const certificate = await wageCertificateFor(prisma, id, cutoff);
    const showWages = kind === "separation" && certificate.details.size > 0;
    const details = (month: YearMonth) => {
      if (!showWages) return [];
      const row = certificate.details.get(month);
      return row
        ? [row.base, row.allowances, row.commute, row.workMinutes].map(text)
        : ["", "", "", ""];
    };
    const headers = [
      "支給月",
      "支払日",
      "賃金計算開始日",
      "賃金計算終了日",
      "賃金支払基礎日数",
      "賃金支払基礎時間（分）",
      "賃金額",
      ...(showWages ? ["基本給", "手当", "通勤手当", "総労働時間（分）"] : []),
    ];
    data = {
      title: kind === "separation" ? "離職証明書の賃金欄" : "休業開始時賃金月額証明書の賃金欄",
      name: employee.name,
      period: `対象末日 ${cutoff} · 11日以上 ${certificate.qualifying} か月`,
      headers,
      rows: [
        ...certificate.rows.map((period) =>
          [
            period.payMonth,
            period.paymentDate,
            period.startsOn,
            period.endsOn,
            period.basisDays,
            period.basisMinutes,
            period.wages,
            ...details(period.payMonth),
          ].map(text),
        ),
        ...certificate.unconfirmed.map(({ run, item }) => [
          run.payMonth,
          run.paymentDate,
          "要確認",
          "要確認",
          "要確認",
          "要確認",
          String(item.input.breakdown?.employmentWages ?? item.result.grossPay),
          ...details(run.payMonth),
        ]),
      ],
    };
  }
  await appendAuditLog(prisma, {
    actor: by,
    action: "labor_register.export",
    entity: "employee",
    entityId: id,
    after: { kind, format },
  });
  if (format === "pdf")
    return pdfResponse(await laborPdf(data), "labor-register.pdf", `${data.title}.pdf`);
  return downloadResponse(
    "\uFEFF" +
      [[data.title, data.name, data.period], data.headers, ...data.rows]
        .map((row) => row.map(csvCell).join(","))
        .join("\r\n") +
      "\r\n",
    {
      fileName: "labor-register.csv",
      utf8FileName: `${data.title}.csv`,
      contentType: "text/csv; charset=utf-8",
    },
  );
}
