import { loadFirstMonthGuide, todayInJapan, type FirstMonthGuide as Guide } from "@niho-finance/db";
import { db } from "@/lib/data";
import { formatDate } from "@/lib/format";
import { FirstMonthGuideCard, type GuideView } from "./first-month-guide-client";
import { shouldRenderFirstMonthGuide } from "./first-month-guide-visibility";

/** What the card shows, as plain values (no Date or bigint crosses to the client). */
function toGuideView(guide: Guide): GuideView {
  return {
    doneCount: guide.doneCount,
    total: guide.total,
    allDone: guide.allDone,
    shownAgain: guide.shownAgain,
    steps: guide.steps.map((step) => ({
      key: step.key,
      title: step.title,
      description: step.description,
      href: step.href,
      cta: step.cta,
      done: step.done,
      doneBy: step.doneBy,
      deadlines: step.deadlines.map((deadline) => ({
        id: deadline.id,
        title: deadline.title,
        dateText: formatDate(deadline.dueDate),
        statusText: deadline.statusText,
        status: deadline.status,
      })),
      moreDeadlines: step.moreDeadlines,
      noDeadlinesYet: step.noDeadlinesYet,
    })),
  };
}

/** The guide is moved to the top and kept open while the book has no account or posted entry. */
export async function FirstMonthGuide({ forceOpen = false }: { forceOpen?: boolean }) {
  const guide = await loadFirstMonthGuide(await db(), todayInJapan());
  if (!guide || !shouldRenderFirstMonthGuide(guide, forceOpen)) return null;
  return <FirstMonthGuideCard guide={toGuideView(guide)} forceOpen={forceOpen && !guide.allDone} />;
}
