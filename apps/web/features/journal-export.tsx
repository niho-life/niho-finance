import { pendingJournalExport } from "@niho-finance/db";
import { db } from "@/lib/data";
import { PageHeader } from "@/components/ui/page-header";
import { HomeMetric } from "@/app/(app)/_home/home-metric";
import { nextDeadlines } from "@/app/(app)/_home/next-deadlines";
import { Deadlines } from "./deadlines";
import type { Feature } from "./types";
export const journalExport: Feature = {
  routes: ["(app)/export"],
  nav: { withoutBooks: { key: "export", label: "仕訳の書き出し", href: "/export" } },
  home: async ({ shell, actions, actionMetric, books }) => {
    if (books) return null;
    const { today } = shell;
    const prisma = await db();
    const pending = await prisma.journalEntry.count({ where: pendingJournalExport });
    const deadlines = nextDeadlines([], actions.items, false);
    return (
      <>
        <PageHeader title="ホーム" meta={shell.companyName ?? ""} />
        <section aria-label="状況" className="mb-6 grid gap-3 min-[600px]:grid-cols-2">
          {actionMetric}
          <HomeMetric
            href="/export"
            label="未渡しの仕訳"
            value={pending.toLocaleString("ja-JP")}
            unit="件"
          />
        </section>
        {deadlines.length > 0 && <Deadlines today={today} deadlines={deadlines} />}
      </>
    );
  },
};
