import { activeJournalImport } from "@niho-finance/db";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { JournalImportForm, Result } from "./journal-import-form";

export const metadata = { title: "仕訳の引き継ぎ" };
export default async function JournalImportPage() {
  const prisma = await db();
  const current = await activeJournalImport(prisma);
  const first = await prisma.fiscalYear.findFirst({ orderBy: { no: "asc" } });
  return (
    <>
      <PageHeader title="仕訳の引き継ぎ" back={{ href: "/settings/handover", label: "引き継ぎ" }} />
      {current ? (
        <Result entry={current} />
      ) : first ? (
        <JournalImportForm
          start={first.startDate.toISOString().slice(0, 10)}
          end={first.endDate.toISOString().slice(0, 10)}
        />
      ) : (
        <p>初期設定から会計期間を作ってください</p>
      )}
    </>
  );
}
