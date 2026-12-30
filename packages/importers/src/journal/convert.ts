import {
  abs,
  exclusiveTaxAmount,
  getTaxCategory,
  inclusiveTaxAmount,
  resolveTaxRule,
  splitRecordedTax,
  sum,
  validateEntry,
  type JournalEntryInput,
  type JournalLineInput,
  type Money,
  type Side,
  type TaxRateRule,
  type ValidationContext,
} from "@niho-finance/ledger";
import type { RowFailure } from "../types";
import { accountKey, type JournalMapping } from "./mapping";
import type { SourceEntry, SourceLine } from "./parse";
import {
  parseSourceTaxName,
  sourceDeductiblePercent,
  sourceTaxInput,
  wholeTaxAmount,
  type TaxInput,
} from "./tax";

export interface JournalContext extends ValidationContext {
  taxRules: Iterable<TaxRateRule>;
  inputTaxAccountId: string;
  outputTaxAccountId: string;
  commonSegmentId: string;
  subAccounts: NonNullable<ValidationContext["subAccounts"]>;
}

export interface ConvertedEntry {
  entry: JournalEntryInput;
  sourceAccounts: string[];
  source: SourceEntry;
}

interface MappedLine {
  source: SourceLine;
  line: JournalLineInput;
  input: TaxInput;
}
interface Body {
  line: JournalLineInput;
  rate: number;
  /** The creditable share of the tax (経過措置), 100 otherwise. */
  percent: number;
  /** The tax the source wrote on this line, if any. */
  written: Money | null;
}
interface Allocation {
  bodies: Body[];
  tax: bigint;
}

/**
 * The tax of the lines whose tax is on its own line. What the source wrote stays; an empty one is
 * worked out from the rate. Under 経過措置 the body holds the share that is not creditable, so the
 * tax is body × rate ÷ (100 + rate × the share left in the body), and only the creditable part is
 * compared with the tax line. The rounding left goes to the largest line that had no tax.
 */
function allocate({ bodies, tax }: Allocation) {
  if (!bodies.length) return;
  let largest: JournalLineInput | undefined;
  for (const { line, rate, percent, written } of bodies) {
    const expected =
      percent === 100
        ? exclusiveTaxAmount(line.amount, rate)
        : (line.amount * BigInt(rate) * 100n) / BigInt(10_000 + rate * (100 - percent));
    line.taxAmount = written ? wholeTaxAmount(written, expected, percent) : expected;
    if (!written && percent === 100 && (!largest || line.amount > largest.amount)) largest = line;
  }
  const creditable = bodies.map(({ line, percent }) => (line.taxAmount * BigInt(percent)) / 100n);
  const difference = tax - sum(creditable);
  if (abs(difference) > BigInt(bodies.length))
    throw new Error("行の税額と、仮払消費税・仮受消費税の行の額が合いません");
  if (largest) largest.taxAmount += difference;
}

/** freee does not ask for a 摘要: an entry without one is named after its 取引先, else its 科目. */
function nameOf({ debits, credits }: SourceEntry) {
  const partners = new Set([...debits, ...credits].flatMap(({ partner }) => partner ?? []));
  const [first] = partners;
  if (first) return partners.size > 1 ? `${first} ほか` : first;
  return [debits[0]?.account, credits[0]?.account].filter(Boolean).join(" / ");
}

function convert(
  source: SourceEntry,
  mapped: MappedLine[],
  context: JournalContext,
  taxAccountNames: { input: string; output: string },
) {
  const { fiscalYear, inputTaxAccountId, outputTaxAccountId, commonSegmentId } = context;
  const inclusive =
    fiscalYear.consumptionTax === "exempt" || fiscalYear.accountingMethod === "tax_inclusive";
  const isTax = (id: string) => id === inputTaxAccountId || id === outputTaxAccountId;
  const hasTax = mapped.some(({ line }) => isTax(line.accountId));
  if (!commonSegmentId.trim()) throw new Error("共通のセグメントがありません");
  if (inclusive && (hasTax || mapped.some((item) => item.input === "separate")))
    throw new Error("税込経理に税抜の伝票は取り込めません");
  const lines: JournalLineInput[] = [];
  const sourceAccounts: string[] = [];
  const groups = new Map<string, Allocation>();
  const group = (id: string, side: Side) => {
    const key = JSON.stringify([id, side]);
    let value = groups.get(key);
    if (!value) {
      value = { bodies: [], tax: 0n };
      groups.set(key, value);
    }
    return value;
  };
  let filledTaxCount = 0;
  for (const { source: original, line, input } of mapped) {
    lines.push(line);
    sourceAccounts.push(original.account);
    const category = getTaxCategory(line.taxCategoryCode);
    if (!category) throw new Error("税区分がありません");
    if (isTax(line.accountId)) {
      if (category.kind === "taxable") throw new Error("消費税行に課税区分があります");
      group(line.accountId, line.side).tax += line.amount;
      continue;
    }
    if (category.kind !== "taxable") continue;
    const rule = resolveTaxRule(category.code, source.date, context.taxRules);
    if (!rule) throw new Error("取引日の税率がありません");
    const stated = sourceDeductiblePercent(original.taxName);
    if (stated !== null && stated !== rule.deductiblePercent)
      throw new Error("控除割合が取引日の規則と一致しません");
    const percent = rule.deductiblePercent ?? 100;
    const contained = inclusiveTaxAmount(line.amount, rule.ratePercent);
    if (inclusive) {
      if (original.taxAmount === null) filledTaxCount++;
      line.taxAmount = wholeTaxAmount(original.taxAmount ?? contained, contained, percent);
      continue;
    }
    const purchase = category.direction === "purchase";
    const accountId = purchase ? inputTaxAccountId : outputTaxAccountId;
    if (input === "separate" || (input === "unspecified" && hasTax)) {
      group(accountId, line.side).bodies.push({
        line,
        rate: rule.ratePercent,
        percent,
        // 弥生 writes 0 when the tax is on its own line.
        written: original.taxAmount || null,
      });
      continue;
    }
    if (original.taxAmount === null && contained) throw new Error("税込の行に税額がありません");
    const split = splitRecordedTax(
      line.amount,
      wholeTaxAmount(original.taxAmount ?? 0n, contained, percent),
      "tax_exclusive",
      percent,
    );
    line.amount = split.amount;
    line.taxAmount = split.taxAmount;
    if (split.taxLineAmount > 0n) {
      lines.push({
        accountId,
        side: line.side,
        amount: split.taxLineAmount,
        taxAmount: 0n,
        taxCategoryCode: "na",
        segmentId: commonSegmentId,
      });
      sourceAccounts.push(purchase ? taxAccountNames.input : taxAccountNames.output);
    }
  }
  for (const allocation of groups.values()) allocate(allocation);
  const entry: JournalEntryInput = {
    entryDate: source.date,
    description: source.description || nameOf(source),
    kind: source.adjusting ? "adjusting" : "normal",
    sourceKind: "import",
    lines,
  };
  const validation = validateEntry(entry, context);
  if (!validation.ok) throw new Error(validation.errors.map((error) => error.message).join("、"));
  return { converted: { entry, sourceAccounts, source }, filledTaxCount };
}

function missingNames() {
  const counts = new Map<string, number>();
  return {
    add(name: string) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    },
    list() {
      return Array.from(counts, ([name, count]) => ({ name, count }));
    },
  };
}

export function convertSourceEntries(
  entries: readonly SourceEntry[],
  mapping: JournalMapping,
  context: JournalContext,
) {
  const accounts = new Map(mapping.accounts.map((item) => [accountKey(item), item]));
  const taxRules = [...context.taxRules];
  // A tax line made here is reconciled under the name the old software gives that account.
  const sourceNameOf = (accountId: string, fallback: string) =>
    mapping.accounts.find((item) => item.accountId === accountId)?.account ?? fallback;
  const taxAccountNames = {
    input: sourceNameOf(context.inputTaxAccountId, "仮払消費税"),
    output: sourceNameOf(context.outputTaxAccountId, "仮受消費税"),
  };
  const converted: ConvertedEntry[] = [];
  const failures: RowFailure[] = [];
  const missingAccounts = missingNames();
  const missingDepartments = missingNames();
  const unknownTaxes = missingNames();
  let filledTaxCount = 0;
  for (const source of entries) {
    const mapped: MappedLine[] = [];
    for (const side of ["debit", "credit"] as const) {
      for (const original of side === "debit" ? source.debits : source.credits) {
        const account = accounts.get(accountKey(original));
        const segmentId = original.department
          ? mapping.departments?.get(original.department)
          : context.commonSegmentId;
        const parsed = parseSourceTaxName(original.taxName, side);
        const code =
          mapping.taxes?.get(original.taxName) ?? ("code" in parsed ? parsed.code : undefined);
        if (!account)
          missingAccounts.add([original.account, original.subAccount].filter(Boolean).join(" / "));
        if (!segmentId && original.department) missingDepartments.add(original.department);
        if (!code) unknownTaxes.add(original.taxName);
        if (!account || !code || !segmentId) continue;
        mapped.push({
          source: original,
          input: "input" in parsed ? parsed.input : sourceTaxInput(original.taxName),
          line: {
            side,
            accountId: account.accountId,
            subAccountId: account.subAccountId,
            partnerId: original.partner
              ? (mapping.partners?.get(original.partner) ?? account.partnerId)
              : account.partnerId,
            segmentId,
            amount: original.amount,
            taxAmount: original.taxAmount ?? 0n,
            taxCategoryCode: code,
            description: original.description,
          },
        });
      }
    }
    if (mapped.length !== source.debits.length + source.credits.length) {
      failures.push({ rowNumber: source.firstRow, reason: "対応が決まっていません" });
      continue;
    }
    try {
      const result = convert(source, mapped, { ...context, taxRules }, taxAccountNames);
      converted.push(result.converted);
      filledTaxCount += result.filledTaxCount;
    } catch (error) {
      failures.push({
        rowNumber: source.firstRow,
        reason: error instanceof Error ? error.message : "仕訳を変換できません",
      });
    }
  }
  return {
    entries: converted,
    failures,
    filledTaxCount,
    missingAccounts: missingAccounts.list(),
    missingDepartments: missingDepartments.list(),
    unknownTaxes: unknownTaxes.list(),
  };
}
