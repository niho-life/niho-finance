import { redirect } from "next/navigation";
import { features } from "@/features";
import { db } from "@/lib/data";
import { loadSetupProgress } from "@/lib/shell";
import { CompanyStep } from "./company-step";
import { isReachable, stepFromSlug, stepHref, type WizardStep } from "./steps";
export default async function SetupPage({ searchParams }: PageProps<"/setup">) {
  const { step: slug, balance, handover } = await searchParams;
  const progress = await loadSetupProgress();
  const requested = stepFromSlug(slug);
  let step: WizardStep;
  if (requested === null) {
    if (progress.current === "complete") redirect("/");
    step = progress.current;
  } else if (isReachable(requested, progress)) {
    step = requested;
  } else {
    redirect(progress.current === "complete" ? "/" : stepHref(progress.current));
  }

  const prisma = await db();
  const Setup = features.find((feature) => feature.setup)?.setup?.Page;
  if (Setup)
    return (
      <Setup
        handover={handover === "1" && features.some((feature) => feature.bookSetup)}
        showBalance={balance === "1"}
        step={step}
        progress={progress}
        prisma={prisma}
      />
    );
  if (step !== "company") redirect("/");
  return (
    <section className="rounded-card border border-border bg-surface px-5 py-6 md:px-7">
      <h1 className="text-[20px] font-extrabold">会社情報</h1>
      <p className="mt-1 mb-6 text-[14px] text-muted">会社の基本情報を登録します。</p>
      <CompanyStep prisma={prisma} accounting={false} />
    </section>
  );
}
