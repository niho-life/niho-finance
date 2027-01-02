import type { getWorkflowRequest } from "@niho-finance/db";
import { Text, View } from "@react-pdf/renderer";
import { formatAmount, formatDate, formatDateTime } from "@/lib/format";
import { downloadResponse } from "./download";
import { ReportDocument } from "./document";
import { renderPdf } from "./render";

type Request = NonNullable<Awaited<ReturnType<typeof getWorkflowRequest>>>;

function shown(field: Request["form"]["fields"][number], value: string | boolean | undefined) {
  if (typeof value === "boolean") return value ? "はい" : "いいえ";
  if (!value) return "—";
  if (field.kind === "amount") return `${formatAmount(BigInt(value))} 円`;
  if (field.kind === "date") return formatDate(value);
  return field.unit ? `${value} ${field.unit}` : value;
}

const time = (value: Date | null) => (value ? formatDateTime(value) : "");

export async function workflowResponse(row: Request, company: string) {
  const rows: [string, string][] = [
    ["様式", row.form.name],
    ["件名", row.title],
    ["申請者", row.applicant.name],
    ["申請日", time(row.submittedAt)],
    ...row.form.fields.map((field): [string, string] => [
      field.label,
      shown(field, row.values[field.key]),
    ]),
    ...row.attachments.map((file): [string, string] => ["添付", file.name]),
    ...row.steps
      .filter((step) => step.status === "approved")
      .map((step): [string, string] => [
        "承認",
        `${step.approver ?? "名前未登録"}\u3000${time(step.decidedAt)}`,
      ]),
  ];
  const bytes = await renderPdf(
    <ReportDocument
      title="稟議・届出"
      company={company}
      periodLabel={`No. ${row.no}\u3000${row.statusLabel}`}
    >
      {rows.map(([label, value], index) => (
        <View
          key={index}
          style={{
            flexDirection: "row",
            gap: 12,
            paddingVertical: 6,
            borderBottomWidth: 0.5,
            borderBottomColor: "#d4d4d4",
          }}
        >
          <Text style={{ width: 110, color: "#666666" }}>{label}</Text>
          <Text style={{ flex: 1 }}>{value}</Text>
        </View>
      ))}
    </ReportDocument>,
  );
  return downloadResponse(bytes, {
    contentType: "application/pdf",
    fileName: `request-${row.no}.pdf`,
    utf8FileName: `申請-${row.no}.pdf`,
  });
}
