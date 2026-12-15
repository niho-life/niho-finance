import { AutoSubmitSelect } from "./auto-submit-select";
import { COMPACT_CONTROL } from "./condition-form";

export function StatementDisplaySelect({ monthly }: { monthly: boolean }) {
  return (
    <AutoSubmitSelect
      name="display"
      aria-label="表示"
      defaultValue={monthly ? "monthly" : "total"}
      className={COMPACT_CONTROL}
    >
      <option value="total">期間の合計</option>
      <option value="monthly">月ごと</option>
    </AutoSubmitSelect>
  );
}
