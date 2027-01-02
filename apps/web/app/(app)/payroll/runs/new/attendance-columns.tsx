import {
  attendanceFields,
  attendanceMinutes,
  attendanceClock,
  fields,
  timeFields,
  needsTimeFormat,
  requiredFields,
  suggestMapping,
  type Field,
  type AttendanceMapping,
  type TimeFormat,
} from "@niho-finance/payroll";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Select } from "@/components/ui/form";
import type { Preview } from "./attendance-import";

const formats: Record<TimeFormat, string> = {
  decimal: "160.5 は 160 時間 30 分",
  clock: "160.30 は 160 時間 30 分",
  minutes: "9630 は 160 時間 30 分",
};

export function AttendanceColumns({
  preview,
  mapping,
  onChange,
}: {
  preview: Preview;
  mapping: AttendanceMapping;
  onChange: (next: AttendanceMapping) => void;
}) {
  const id = useId();
  const selected = Object.values(mapping.fields).flat();
  const add = (key: Field, name: string) =>
    onChange({
      ...mapping,
      ignored: mapping.ignored.filter((value) => value !== name),
      fields: { ...mapping.fields, [key]: [...mapping.fields[key], name] },
    });
  const remove = (key: Field, name: string) =>
    onChange({
      ...mapping,
      fields: { ...mapping.fields, [key]: mapping.fields[key].filter((value) => value !== name) },
    });
  const names = preview.columns.map(({ name }) => name);
  const gone = fields.flatMap((key) =>
    mapping.fields[key]
      .filter((name) => !names.includes(name))
      .map((name) => `${name}（${attendanceFields[key]}）`),
  );
  // A column the server asked about stays here after it is decided, so the list does not jump.
  const unresolved = preview.decisions.filter(
    (name) => preview.open.ambiguous.includes(name) || !selected.includes(name),
  );
  const decide = (name: string, choice: string) =>
    onChange({
      ...mapping,
      ignored: [
        ...mapping.ignored.filter((value) => value !== name),
        ...(choice === "ignore" ? [name] : []),
      ],
      fields: Object.fromEntries(
        fields.map((key) => {
          const rest = mapping.fields[key].filter((value) => value !== name);
          return [key, key === choice ? [...rest, name] : rest];
        }),
      ) as AttendanceMapping["fields"],
    });
  const timeColumns = timeFields
    .flatMap((key) => mapping.fields[key])
    .map((name) => preview.columns.find((column) => column.name === name));
  const needsFormat = timeColumns.some((column) => column?.numeric);
  const sample = timeColumns.map((column) => column?.first ?? "").find(needsTimeFormat);
  return (
    <div className="space-y-4">
      {unresolved.length > 0 && (
        <section className="space-y-2">
          <h3 className="font-bold">使い方を決める列</h3>
          <p className="text-sm">
            残業や深夜の数え方はサービスで違います。給与規程に合う項目を選んでください。
          </p>
          {unresolved.map((name, i) => (
            <FormField
              key={name}
              label={name}
              help={preview.columns.find((column) => column.name === name)?.values.join(" / ")}
              htmlFor={`${id}-ambiguous-${i}`}
            >
              <Select
                id={`${id}-ambiguous-${i}`}
                value={
                  mapping.ignored.includes(name)
                    ? "ignore"
                    : (fields.find((key) => mapping.fields[key].includes(name)) ?? "")
                }
                onChange={(event) => decide(name, event.currentTarget.value)}
              >
                <option value="">選択</option>
                <option value="ignore">使わない</option>
                {fields.map((key) => (
                  <option key={key} value={key}>
                    {attendanceFields[key]}
                  </option>
                ))}
              </Select>
            </FormField>
          ))}
        </section>
      )}
      {needsFormat && (
        <FormField label="時間の読み方" htmlFor={`${id}-format`} required>
          <Select
            id={`${id}-format`}
            value={mapping.timeFormat ?? ""}
            onChange={(event) =>
              onChange({ ...mapping, timeFormat: event.currentTarget.value as TimeFormat })
            }
          >
            <option disabled value="">
              選択
            </option>
            {Object.entries(formats).map(([key, label]) => (
              <option value={key} key={key}>
                {label}
              </option>
            ))}
          </Select>
          {sample && mapping.timeFormat && (
            <p className="text-sm">
              {sample} → {attendanceClock(attendanceMinutes(sample, mapping.timeFormat))}
            </p>
          )}
        </FormField>
      )}
      <h3 className="font-bold">列の対応</h3>
      {gone.length > 0 && (
        <div className="space-y-2 text-sm">
          <p>
            前回使った列が、この CSV にありません: {gone.join("・")}
            。代わりの列を足して、無い列を外してください。
          </p>
          <Button size="sm" onClick={() => onChange(suggestMapping(names))}>
            この CSV の見出しから選び直す
          </Button>
        </div>
      )}
      <ColumnFields
        id={id}
        fields={fields}
        labels={attendanceFields}
        requiredFields={requiredFields}
        columns={preview.columns}
        selected={mapping.fields}
        add={add}
        remove={remove}
      />
    </div>
  );
}

export function ColumnFields<K extends string>({
  id,
  fields,
  labels,
  requiredFields,
  columns,
  selected,
  add,
  remove,
}: {
  id: string;
  fields: K[];
  labels: Record<K, string>;
  requiredFields: K[];
  columns: { name: string; values: string[] }[];
  selected: Record<K, string[]>;
  add: (key: K, name: string) => void;
  remove: (key: K, name: string) => void;
}) {
  const names = columns.map((c) => c.name);
  return (
    <div className="divide-y divide-border">
      {fields.map((key) => (
        <div
          key={key}
          className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-start gap-2 py-2 text-sm"
        >
          <label htmlFor={`${id}-${key}`} className="pt-2 font-bold">
            {labels[key]}
            {key === "workedMinutes" && (
              <span className="block text-xs font-normal text-muted">
                残業と法定休日の労働を含む時間。分かれているときは列を足してください
              </span>
            )}
            {requiredFields.includes(key) && (
              <span className="ml-1 text-xs font-normal text-muted">必須</span>
            )}
          </label>
          <div className="min-w-0 space-y-1">
            {selected[key].map((name) => (
              <div
                key={name}
                className="flex items-center justify-between gap-1 rounded-lg border border-border px-2"
              >
                <span className="break-all">
                  {name}
                  {names.includes(name) ? null : (
                    <span className="ml-1 text-xs text-danger">この CSV にありません</span>
                  )}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`${labels[key]}から${name}を外す`}
                  onClick={() => remove(key, name)}
                >
                  ×
                </Button>
              </div>
            ))}
            <Select
              id={`${id}-${key}`}
              value=""
              onChange={(event) => add(key, event.currentTarget.value)}
            >
              <option value="" disabled>
                列を足す
              </option>
              {columns
                .filter(({ name }) => !selected[key].includes(name))
                .map(({ name, values }) => (
                  <option key={name} value={name}>
                    {name} · {values.join(" / ")}
                  </option>
                ))}
            </Select>
          </div>
        </div>
      ))}
    </div>
  );
}
