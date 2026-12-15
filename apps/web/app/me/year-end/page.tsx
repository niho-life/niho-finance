import { getOwnYearEndSubmission } from "@niho-finance/db";
import { findYearEndTable } from "@niho-finance/payroll";
import { declarationDraftOf, yearEndOptions } from "@/app/(app)/payroll/_lib/year-end-views";
import { PageHeader } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { YearEndWizard } from "./wizard";

export const metadata = { title: "年末調整" };

export default async function OwnYearEndPage() {
  const user = await selfServiceIdentity();
  const data = user.employeeId
    ? await getOwnYearEndSubmission(await db(), user.employeeId, user.email)
    : null;
  return (
    <>
      <PageHeader
        title="年末調整"
        meta={data ? `${data.year} 年分 · 提出期限 ${data.due}` : undefined}
      />
      {!data ? (
        <p className="text-sm">年末調整の依頼はありません。</p>
      ) : data.status === "submitted" || data.status === "accepted" ? (
        <p className="text-sm">
          {data.status === "accepted"
            ? "経理が確認しました。"
            : "提出しました。経理が内容を確かめます。"}
        </p>
      ) : (
        <YearEndWizard
          key={data.id}
          id={data.id}
          year={data.year}
          revision={data.revision}
          step={data.returnStep ?? data.step}
          returnStep={data.returnStep}
          reason={data.returnReason}
          inherited={data.inherited}
          askPrevious={data.askPrevious}
          initial={declarationDraftOf(data.declaration)}
          initialFiles={data.files}
          options={yearEndOptions(findYearEndTable(data.year).birthDates)}
        />
      )}
    </>
  );
}
