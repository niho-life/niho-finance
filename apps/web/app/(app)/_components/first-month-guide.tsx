import { loadFirstMonthGuide, todayInJapan, type FirstMonthGuide as Guide } from "@niho-finance/db";
import { payrollVisibility } from "@/lib/authz";
import { db } from "@/lib/data";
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
      href: step.href,
      cta: step.cta,
      done: step.done,
      doneBy: step.doneBy,
    })),
  };
}

/** The guide is moved to the top and kept open while the book has no account or posted entry. */
export async function FirstMonthGuide({ forceOpen = false }: { forceOpen?: boolean }) {
  const guide = await loadFirstMonthGuide(await db(), todayInJapan(), {
    payroll: (await payrollVisibility()).payrollDetail,
  });
  if (!guide || !shouldRenderFirstMonthGuide(guide, forceOpen)) return null;
  return <FirstMonthGuideCard guide={toGuideView(guide)} forceOpen={forceOpen && !guide.allDone} />;
}
