import { ButtonLink } from "@/components/ui/button";

import type { Context } from "./data";

export function ProfitLink({ context, id }: { context: Context; id: string }) {
  return context.profit ? (
    <ButtonLink className="min-h-11" href={context.profit.prefix + id}>
      収支
    </ButtonLink>
  ) : null;
}
