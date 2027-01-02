import type { AiArea } from "@niho-finance/db";
import type { ReactNode } from "react";
import { Checkbox } from "@/components/ui/form";
import { AI_AREA_LABELS } from "@/lib/ai-areas";

/** The areas to hand over, for the company (設定) and for one connection (許可の画面). */
export function AiAreaField({
  legend,
  areas,
  checked,
  onChange,
  customers,
}: {
  legend: string;
  areas: readonly AiArea[];
  checked: readonly string[];
  onChange?: (area: AiArea, checked: boolean) => void;
  /** What is asked under 顧客と案件 before it is chosen. */
  customers?: ReactNode;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1 text-[13px] font-bold">{legend}</legend>
      <div className="divide-y divide-border border-y border-border">
        {areas.map((area) => {
          const { label, note } = AI_AREA_LABELS[area];
          return (
            <div key={area}>
              <Checkbox
                id={`ai-area-${area}`}
                name="areas"
                value={area}
                defaultChecked={checked.includes(area)}
                onChange={(event) => onChange?.(area, event.target.checked)}
                className="flex min-h-11 w-full py-2"
                label={
                  <>
                    {label}
                    {note ? <span className="block text-[12px] text-muted">{note}</span> : null}
                  </>
                }
              />
              {area === "customers" ? customers : null}
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}
