"use client";

import { headerKey } from "@niho-finance/importers/csv/guess";
import { Button } from "@/components/ui/button";
import { Checkbox, describedBy, FormField, Input, Select } from "@/components/ui/form";
import {
  MAPPING_COLUMN_LABELS,
  changeAmountMode,
  type AmountMode,
  type DirectionValues,
  type MappingColumn,
  MAPPING_ORDER_LABELS,
  REQUIRED_MAPPING_COLUMNS,
  type MappingDraft,
  type MappingOrder,
} from "../_lib/mapping";

export interface ColumnOption {
  /** The 0-based column index as text. */
  value: string;
  label: string;
}

/** `1 列目` … for a mapping without a file (取込の設定). */
export function numberedColumns(count: number): ColumnOption[] {
  return Array.from({ length: count }, (_, index) => ({
    value: String(index),
    label: `${index + 1} 列目`,
  }));
}

const HEADER_LABEL_LENGTH = 14;

/** `1 列目: 日付` from the first non-empty cell of each column (the CSV screen). */
export function columnsOfTable(
  table: readonly string[][],
  columnCount: number,
  headerRows = 1,
): ColumnOption[] {
  return Array.from({ length: columnCount }, (_, index) => {
    const cell =
      table[headerRows - 1]?.[index]?.trim() ||
      table.map((row) => row[index]?.trim() ?? "").find((text) => text !== "");
    const name =
      cell === undefined
        ? ""
        : cell.length > HEADER_LABEL_LENGTH
          ? `${cell.slice(0, HEADER_LABEL_LENGTH)}…`
          : cell;
    return {
      value: String(index),
      label: name ? `${index + 1} 列目: ${name}` : `${index + 1} 列目`,
    };
  });
}

/**
 * The column mapping of 汎用 (12-imports §1.2): 日付・摘要 and either 金額（符号付き） or 出金・入金,
 * with 残高・相手, ヘッダ行の数, the sign and the order. `errorOf` takes the path inside the
 * mapping (`columns.date`, `headerRows`).
 */
export function MappingFields({
  idPrefix,
  draft,
  onChange,
  columns,
  errorOf,
  directionWords,
  onDirectionChange,
}: {
  idPrefix: string;
  draft: MappingDraft;
  directionWords?: string[];
  onDirectionChange?: (draft: MappingDraft) => void;
  onChange: (draft: MappingDraft) => void;
  columns: readonly ColumnOption[];
  errorOf: (path: string) => string | undefined;
}) {
  // A saved column beyond the file's columns stays choosable (and visible) instead of vanishing.
  const known = new Set(columns.map((column) => column.value));
  const amountColumns: MappingColumn[] =
    draft.mode === "split"
      ? ["withdrawal", "deposit"]
      : draft.mode === "direction"
        ? ["amount", "direction"]
        : ["amount"];
  const dateColumns: MappingColumn[] = draft.splitDate ? ["date", "month", "day"] : ["date"];
  const values = draft.directionValues ?? { deposit: [], withdrawal: [], ignore: [] };
  const groups = ["deposit", "withdrawal", "ignore"] as const;
  const labels = { deposit: "入金", withdrawal: "出金", ignore: "取り込まない" };
  function chooseWord(word: string, choice: string) {
    const next: DirectionValues = { deposit: [], withdrawal: [], ignore: [] };
    for (const group of groups) {
      next[group] = values[group].filter((item) => headerKey(item) !== word);
      if (group === choice) next[group].push(word);
    }
    onChange({ ...draft, directionValues: next });
  }
  return (
    <div className="flex flex-col gap-4">
      <FormField label="金額の読み方" htmlFor={`${idPrefix}-mode`}>
        <Select
          id={`${idPrefix}-mode`}
          value={draft.mode}
          onChange={(event) =>
            onChange(changeAmountMode(draft, event.currentTarget.value as AmountMode))
          }
        >
          <option value="signed">符号付きの金額</option>
          <option value="split">入金と出金が別の列</option>
          <option value="direction">金額と入出金の区分</option>
        </Select>
      </FormField>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {(
          [
            ...dateColumns,
            ...amountColumns,
            "description",
            "balance",
            "counterparty",
          ] satisfies MappingColumn[]
        ).map((column) => {
          const id = `${idPrefix}-${column}`;
          const error = errorOf(`columns.${column}`);
          const value = draft.columns[column];
          const required = REQUIRED_MAPPING_COLUMNS.has(column) || column === "amount";
          return (
            <FormField
              key={column}
              label={column === "date" && draft.splitDate ? "年" : MAPPING_COLUMN_LABELS[column]}
              htmlFor={id}
              required={required}
              error={error}
            >
              <Select
                id={id}
                value={value}
                onChange={(event) => {
                  const next = {
                    ...draft,
                    columns: { ...draft.columns, [column]: event.currentTarget.value },
                  };
                  if (column === "direction") {
                    next.directionValues = undefined;
                    next.ignoredDirectionColumns = undefined;
                    if (event.currentTarget.value && onDirectionChange) {
                      onDirectionChange(next);
                      return;
                    }
                  }
                  onChange(next);
                }}
                {...describedBy(id, { error })}
              >
                <option value="">{required ? "選んでください" : "なし"}</option>
                {value !== "" && !known.has(value) ? (
                  <option value={value}>{`${Number(value) + 1} 列目`}</option>
                ) : null}
                {columns.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
              {column === "date" && (
                <Checkbox
                  id={`${idPrefix}-split-date`}
                  label="年・月・日が別の列"
                  checked={draft.splitDate}
                  onChange={(event) =>
                    onChange({
                      ...draft,
                      splitDate: event.currentTarget.checked,
                      columns: { ...draft.columns, month: "", day: "" },
                    })
                  }
                />
              )}
            </FormField>
          );
        })}
      </div>
      {draft.mode === "direction" && draft.columns.direction && (
        <div className="flex flex-col gap-2">
          {directionWords
            ? directionWords.map((word, index) => (
                <FormField key={word} label={word} htmlFor={`${idPrefix}-word-${index}`}>
                  <Select
                    id={`${idPrefix}-word-${index}`}
                    value={
                      groups.find((group) =>
                        values[group].some((item) => headerKey(item) === word),
                      ) ?? ""
                    }
                    onChange={(event) => chooseWord(word, event.currentTarget.value)}
                  >
                    <option value="">選んでください</option>
                    {groups.map((group) => (
                      <option key={group} value={group}>
                        {labels[group]}
                      </option>
                    ))}
                  </Select>
                </FormField>
              ))
            : groups.map((group) => (
                <FormField
                  key={group}
                  label={labels[group]}
                  htmlFor={`${idPrefix}-${group}-words`}
                  help="複数の語は「、」で区切ります"
                >
                  <Input
                    id={`${idPrefix}-${group}-words`}
                    value={values[group].join("、")}
                    onChange={(event) =>
                      onChange({
                        ...draft,
                        directionValues: {
                          ...values,
                          [group]:
                            event.currentTarget.value === ""
                              ? []
                              : event.currentTarget.value.split("、"),
                        },
                      })
                    }
                  />
                </FormField>
              ))}
          {errorOf("directionValues") && (
            <p role="alert" className="text-danger">
              {errorOf("directionValues")}
            </p>
          )}
        </div>
      )}
      {draft.ignoredDirectionColumns?.length ? (
        <div className="flex flex-wrap items-center gap-2 text-[14px]">
          <span>
            入出金の区分に使わない列:{" "}
            {draft.ignoredDirectionColumns
              .map(
                (column) =>
                  columns.find(({ value }) => value === String(column))?.label ??
                  `${column + 1} 列目`,
              )
              .join("、")}
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onChange({ ...draft, ignoredDirectionColumns: undefined })}
          >
            指定を外す
          </Button>
        </div>
      ) : null}
      <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <FormField
          label="ヘッダ行の数"
          htmlFor={`${idPrefix}-header-rows`}
          help="先頭から読み飛ばす行の数"
          error={errorOf("headerRows")}
        >
          <Input
            id={`${idPrefix}-header-rows`}
            type="number"
            inputMode="numeric"
            min={0}
            max={50}
            value={draft.headerRows}
            onChange={(event) => onChange({ ...draft, headerRows: event.currentTarget.value })}
            {...describedBy(`${idPrefix}-header-rows`, {
              help: true,
              error: errorOf("headerRows"),
            })}
          />
        </FormField>
        <FormField label="並び" htmlFor={`${idPrefix}-order`} error={errorOf("order")}>
          <Select
            id={`${idPrefix}-order`}
            value={draft.order}
            onChange={(event) =>
              onChange({ ...draft, order: event.currentTarget.value as MappingOrder })
            }
          >
            {(Object.keys(MAPPING_ORDER_LABELS) as MappingOrder[]).map((order) => (
              <option key={order} value={order}>
                {MAPPING_ORDER_LABELS[order]}
              </option>
            ))}
          </Select>
        </FormField>
        {draft.mode === "signed" && (
          <div className="sm:col-span-2">
            <Checkbox
              id={`${idPrefix}-invert`}
              label="入出金の符号を逆にする"
              checked={draft.invertSign}
              onChange={(event) => onChange({ ...draft, invertSign: event.currentTarget.checked })}
            />
            {errorOf("invertSign") ? (
              <p className="text-[12px] font-bold text-danger">{errorOf("invertSign")}</p>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
