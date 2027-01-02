import { detectDelimiter, parseCsvTable } from "@niho-finance/ledger";
import {
  checkDepreciationChoice,
  DEPRECIATION_METHOD_LABELS,
  displayDate,
  formatYen,
  isDepreciableAccount,
  isDepreciableAssetTaxed,
  type DepreciationMethod,
  type Money,
} from "@niho-finance/ledger";
import type { Db } from "./audit";
import { fromDbDate } from "./dates";
import { SettingsError } from "./errors";
import { registerFixedAsset, validateAssetCarry } from "./fixed-assets";
import { carriedOpeningYear, type ActorOptions } from "./journal";
import { carriedFixedAssetSchema } from "./schemas/closing";
import { lockSettings, runInTransaction } from "./transaction";

const headings = [
  ["名前", "名称", "資産名", "品名"],
  ["勘定科目", "科目", "科目名", "科目コード"],
  ["取得日", "購入日", "取得年月日"],
  ["供用日", "使用開始日", "使い始めた日", "事業供用日"],
  ["取得価額", "取得金額", "取得価格", "購入額"],
  ["償却方法", "償却法"],
  ["耐用年数", "耐用年"],
  ["期首の償却累計額", "期首償却累計額", "減価償却累計額", "償却累計額"],
  ["改定取得価額", "改定取得価格"],
  ["経過月数", "償却済みの月数"],
  ["年額", "年間償却額", "償却年額"],
  ["償却資産税の対象", "償却資産税", "償却資産申告", "申告対象"],
];
export const fixedAssetImportHeader = headings.map((names) => names[0] ?? "");
const normalize = (value: string) => value.normalize("NFKC").replace(/[\s・()円]/gu, "");
function methodOf(value: string) {
  const key = normalize(value);
  if (key === "一括償却" || key === "一括") return "lump_sum_3y";
  if (key === "即時") return "immediate";
  return (Object.keys(DEPRECIATION_METHOD_LABELS) as DepreciationMethod[]).find(
    (method) => normalize(DEPRECIATION_METHOD_LABELS[method]) === key,
  );
}
function dateOf(value: string) {
  return value
    .normalize("NFKC")
    .replace(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/u, (_, y: string, m: string, d: string) =>
      [y, m.padStart(2, "0"), d.padStart(2, "0")].join("-"),
    );
}
const yen = (value: Money | null | undefined) =>
  value === null || value === undefined ? "" : formatYen(value);
/** `600,00` would be read as 60,000: a misplaced separator is refused rather than guessed. */
function checkAmount(value = "") {
  const digits = value.normalize("NFKC").replace(/[\s¥\\円]/gu, "");
  if (digits.includes(",") && !/^\d{1,3}(,\d{3})+$/u.test(digits))
    throw new SettingsError(`金額の桁区切りを確認してください（${value}）`);
}
function readTable(text: string) {
  let table: string[][];
  try {
    table = parseCsvTable(text, detectDelimiter(text), { rejectUnclosedQuote: true });
  } catch {
    throw new SettingsError("引用符の閉じ忘れを確認してください");
  }
  const [header, ...rows] = table;
  const columns = (header ?? []).map((value) => value.trim());
  const used = new Set<number>();
  const indexes = headings.map((names) => {
    const found = columns.flatMap((value, i) =>
      names.some((name) => normalize(value) === normalize(name)) ? [i] : [],
    );
    if (found.length > 1)
      throw new SettingsError(
        `「${found.map((i) => columns[i]).join("」「")}」は同じ項目として読みます。1 列だけにしてください`,
      );
    found.forEach((i) => used.add(i));
    return found[0] ?? -1;
  });
  if (indexes.some((index, i) => index < 0 && [0, 1, 2, 4, 5, 7].includes(i)))
    throw new SettingsError(
      "名前・勘定科目・取得日・取得価額・償却方法・期首の償却累計額の見出しを確認してください",
    );
  const result = rows
    .map((cells, index) => ({
      line: index + 2,
      cells: indexes.map((i) => cells[i]?.trim() ?? ""),
      invalid: cells.length > (header?.length ?? 0),
      nonempty: cells.some((cell) => cell.trim()),
    }))
    .filter((row) => row.nonempty);
  if (!result.length) throw new SettingsError("登録する資産を入力してください");
  return { table: result, ignored: columns.filter((value, i) => value && !used.has(i)) };
}

async function inspectImport(db: Db, text: string) {
  const { table, ignored } = readTable(text);
  const first = await carriedOpeningYear(db);
  if (!first) throw new SettingsError("引き継ぎは設立の期より後に帳簿を始めた場合に使えます");
  const [accounts, existing] = await Promise.all([
    db.account.findMany({ where: { isActive: true, group: "fixed_assets" } }),
    db.fixedAsset.findMany({
      where: { voidedAt: null },
      select: { name: true, acquisitionDate: true, cost: true },
    }),
  ]);
  const key = (name: string, date: string, cost: bigint) =>
    JSON.stringify([name, date, cost.toString()]);
  const seen = new Set(
    existing.map((item) => key(item.name, fromDbDate(item.acquisitionDate), item.cost)),
  );
  const rows = table.map(({ line, cells, invalid }) => {
    const [
      name,
      code,
      acquired = "",
      service = "",
      cost,
      method = "",
      life,
      accumulated,
      base,
      months,
      annual,
      tax = "",
    ] = cells;
    const result = { line, cells, duplicate: false, error: "" };
    try {
      if (invalid) throw new SettingsError("列の数を確認してください");
      const account = accounts.find(
        (a) => a.code === code || a.name === code || a.code + " " + a.name === code,
      );
      if (!account || !isDepreciableAccount(account))
        throw new SettingsError("固定資産の勘定科目を確認してください");
      for (const amount of [cost, accumulated, base, annual]) checkAmount(amount);
      const yes = ["対象", "はい", "1", "○", "〇", "true"].includes(tax);
      if (tax && !yes && !["対象外", "いいえ", "0", "×", "false"].includes(tax))
        throw new SettingsError("償却資産税は「対象」か「対象外」で入力してください");
      const parsed = carriedFixedAssetSchema.safeParse({
        source: "carried",
        name,
        accountId: account.id,
        acquisitionDate: dateOf(acquired),
        inServiceDate: dateOf(service || acquired),
        cost,
        method: methodOf(method),
        usefulLifeYears: life,
        carriedAccumulated: accumulated,
        carriedRevisedBase: base,
        monthsBefore: months,
        annualAmount: annual,
        isDepreciableAssetTaxed: tax ? yes : undefined,
      });
      if (!parsed.success)
        throw new SettingsError(parsed.error.issues.map((issue) => issue.message).join("。"));
      const input = parsed.data;
      const used = input.inServiceDate ?? input.acquisitionDate;
      if (used < input.acquisitionDate) throw new SettingsError("供用日は取得日以降にしてください");
      const choice = { ...input, accountCode: account.code, standardChart: account.standardChart };
      const problem = checkDepreciationChoice(choice)[0];
      if (problem) throw new SettingsError(problem.message);
      const carry = validateAssetCarry(choice, used, first.startDate);
      if (used >= first.startDate)
        throw new SettingsError("供用日は最初の期の開始日より前にしてください");
      const taxable =
        isDepreciableAssetTaxed(choice) && !(account.code === "1490" && account.standardChart);
      if (yes && !taxable) throw new SettingsError("この資産は償却資産税の対象外です");
      const identity = key(input.name, input.acquisitionDate, input.cost);
      result.duplicate = seen.has(identity);
      seen.add(identity);
      result.cells = [
        input.name,
        account.name,
        displayDate(input.acquisitionDate),
        displayDate(used),
        formatYen(input.cost),
        DEPRECIATION_METHOD_LABELS[input.method],
        String(input.usefulLifeYears ?? ""),
        yen(input.carriedAccumulated),
        yen(carry.carriedRevisedBase),
        String(carry.monthsBefore ?? ""),
        yen(input.annualAmount),
        tax || (taxable ? "対象" : "対象外"),
      ];
      return { result, input };
    } catch (error) {
      if (!(error instanceof SettingsError)) throw error;
      return { result: { ...result, error: error.message }, input: null };
    }
  });
  return { rows, ignored };
}

export async function previewFixedAssetImport(db: Db, text: string) {
  const { rows, ignored } = await inspectImport(db, text);
  /** `ignored`: the headings that were not read, shown before the registration. */
  return { rows: rows.map((row) => row.result), ignored };
}
export async function importFixedAssets(db: Db, text: string, options: ActorOptions) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "fiscalYears");
    const { rows } = await inspectImport(tx, text);
    const errors = rows.filter((row) => !row.input);
    if (errors.length) throw new SettingsError(`${errors.length} 行を直すと登録できます`);
    for (const row of rows) {
      if (row.input) await registerFixedAsset(tx, row.input, options);
    }
    return rows.length;
  });
}
