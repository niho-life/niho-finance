import { getOwnYearEndSubmission } from "@niho-finance/db";
import { findYearEndTable } from "@niho-finance/payroll";
import { declarationDraftOf, yearEndOptions } from "@/app/(app)/payroll/_lib/year-end-views";
import { formatDate } from "@/lib/format";
import { SelfServiceHeader } from "@/app/me/header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { YearEndWizard } from "./wizard";

export const metadata = { title: "年末調整" };

export default async function OwnYearEndPage() {
  const user = await selfServiceIdentity();
  const data = user.employeeId
    ? await getOwnYearEndSubmission(await db(), user.employeeId, user.email)
    : null;
  const readOnly = data?.status === "submitted" || data?.status === "accepted";
  return (
    <>
      <SelfServiceHeader
        title="年末調整"
        meta={data ? `${data.year} 年分 · 提出期限 ${formatDate(data.due)}` : undefined}
      />
      {!data ? (
        <p className="text-sm">年末調整の依頼はありません</p>
      ) : (
        <YearEndWizard
          key={`${data.id}:${data.status}`}
          readOnly={readOnly}
          accepted={data.status === "accepted"}
          returnRequested={Boolean(data.returnRequestedAt)}
          canRequestReturn={data.canRequestReturn}
          id={data.id}
          year={data.year}
          revision={data.revision}
          step={readOnly ? 0 : (data.returnStep ?? data.step)}
          returnStep={data.returnStep}
          reason={data.returnReason}
          inherited={!readOnly && data.inherited}
          askPrevious={data.askPrevious}
          initial={declarationDraftOf(data.declaration)}
          initialFiles={data.files}
          options={yearEndOptions(findYearEndTable(data.year).birthDates)}
        />
      )}
    </>
  );
}
