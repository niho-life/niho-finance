import { ButtonLink } from "@/components/ui/button";
import { stepHref, type WizardStep } from "./steps";
export function NextLink({ step, label = "次へ" }: { step: WizardStep; label?: string }) {
  return (
    <div className="mt-6 flex justify-end">
      <ButtonLink href={stepHref(step)} variant="primary">
        {label}
      </ButtonLink>
    </div>
  );
}
