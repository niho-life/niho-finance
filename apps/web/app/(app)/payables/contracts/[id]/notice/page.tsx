import { getServiceContract, todayInJapan } from "@niho-finance/db";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { authorize } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDate } from "@/lib/format";
import { NoticeEditor } from "./editor";

export const metadata = { title: "契約の更新・予告" };

export default async function ContractNoticePage({ params }: { params: Promise<{ id: string }> }) {
  await authorize("accountant", { registerFirstOwner: false });
  const { id } = await params;
  const prisma = await db();
  const [contract, documents] = await Promise.all([
    getServiceContract(prisma, id),
    prisma.document.findMany({
      where: { status: { not: "voided" } },
      select: { id: true, originalName: true },
      orderBy: [{ uploadedAt: "desc" }, { id: "asc" }],
    }),
  ]);
  if (!contract) notFound();
  const today = todayInJapan();
  return (
    <>
      <PageHeader
        title="契約の更新・予告"
        meta={`${contract.partner.name} · ${contract.work}`}
        back={{ href: "/expenses", label: "経費・支払" }}
      />
      {contract.noticeDates ? (
        <p className="text-sm">
          更新しない場合の予告期限 {formatDate(contract.noticeDates.noticeBy)}
        </p>
      ) : null}
      <NoticeEditor
        id={contract.id}
        partnerId={contract.partner.mergedIntoId ?? contract.partnerId}
        today={today}
        subject={contract.subject}
        renewal={contract.renewal}
        terminationOn={contract.terminationOn}
        documents={documents.map((row) => ({
          id: row.id,
          name: row.originalName ?? "ファイル名のない証憑",
        }))}
      />
    </>
  );
}
