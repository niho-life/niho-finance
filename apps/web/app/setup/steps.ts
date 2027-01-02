import { features } from "@/features";
import type { SetupProgress, SetupStep } from "@niho-finance/db";

/** Wizard steps as they appear in the URL (`/setup?step=…`) and in the progress bar. */
export type WizardStep = SetupStep | "complete";

export function wizardSteps(): readonly { step: WizardStep; slug: string; label: string }[] {
  const setup = features.find((feature) => feature.setup)?.setup;
  const books = features.find((feature) => feature.bookSetup)?.bookSetup;
  const steps = setup?.steps ?? [];
  return [
    { step: "company", slug: "company", label: "会社情報" },
    ...steps.flatMap((item) =>
      books && item.step === "fiscal_year" ? [item, books.accounts] : [item],
    ),
    ...(books ? [books.opening] : []),
    ...(setup ? [{ step: "complete" as const, slug: "done", label: "完了" }] : []),
  ];
}

export function stepFromSlug(slug: string | string[] | undefined): WizardStep | null {
  if (typeof slug !== "string") return null;
  return wizardSteps().find((item) => item.slug === slug)?.step ?? null;
}

export function stepHref(step: WizardStep): `/setup?step=${string}` {
  const slug = wizardSteps().find((item) => item.step === step)?.slug ?? "company";
  return `/setup?step=${slug}`;
}

/** A step can be opened once the steps it builds on are done (4 and 5 need 1–3). */
export function isReachable(step: WizardStep, progress: SetupProgress): boolean {
  if (!wizardSteps().some((item) => item.step === step)) return false;
  if (progress.booksOff && (step === "accounts" || step === "opening")) return false;
  switch (step) {
    case "company":
      return true;
    case "fiscal_year":
      return progress.done.company;
    case "accounts":
      return progress.done.company && progress.done.fiscal_year;
    case "wallets":
    case "opening":
      return progress.ready;
    case "complete":
      return progress.current === "complete";
  }
}
