import { SOURCE_KIND_LABELS } from "@niho-finance/ledger";
import type { JournalFilters as Filters, ReportSource } from "@niho-finance/reports";
import { journalFilterParams } from "../_lib/journal-query";
import { ReportFilters } from "./report-filters";

export function JournalFilters({ filters, source }: { filters: Filters; source: ReportSource }) {
  const values = journalFilterParams(filters);
  const { review: _review, ...conditions } = values;
  return (
    <ReportFilters values={conditions}>
      <label className="grid gap-1">
        科目
        <select name="account" className="control" defaultValue={values.account ?? ""}>
          <option value="">すべて</option>
          {source.accounts.map(({ id, name, code }) => (
            <option key={id} value={id}>
              {code} {name}
            </option>
          ))}
        </select>
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="grid gap-1">
          金額（円）以上
          <input
            name="minimum"
            className="control min-w-0"
            inputMode="numeric"
            defaultValue={values.minimum ?? ""}
          />
        </label>
        <label className="grid gap-1">
          金額（円）以下
          <input
            name="maximum"
            className="control min-w-0"
            inputMode="numeric"
            defaultValue={values.maximum ?? ""}
          />
        </label>
      </div>
      <label className="grid gap-1">
        税区分
        <select name="tax" className="control" defaultValue={values.tax ?? ""}>
          <option value="">すべて</option>
          {source.taxCategories.map(({ code, name }) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1">
        登録元
        <select name="origin" className="control" defaultValue={values.origin ?? ""}>
          <option value="">すべて</option>
          {Object.entries(SOURCE_KIND_LABELS).map(([code, label]) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1">
        証憑
        <select name="evidence" className="control" defaultValue={values.evidence ?? ""}>
          <option value="">すべて</option>
          <option value="present">あり</option>
          <option value="missing">なし</option>
        </select>
      </label>
    </ReportFilters>
  );
}
