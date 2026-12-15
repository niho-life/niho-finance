import { parseCsvTable } from "@niho-finance/importers";
import { parseYenInput } from "@niho-finance/ledger";

type Named = { id: string; name: string };

export function readAllowanceCsv(text: string, employees: Named[], allowances: Named[]) {
  const [header, ...rows] = parseCsvTable(text.replace(/^\uFEFF/, ""));
  if (header?.map((cell) => cell.trim()).join(",") !== "従業員,項目,金額") {
    return { errors: ["先頭行を「従業員,項目,金額」にしてください"], values: [] };
  }
  if (!rows.length) return { errors: ["取り込む行がありません"], values: [] };
  const errors: string[] = [];
  const values: { employeeId: string; allowanceId: string; amount: string }[] = [];
  const used = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const [person, label, amount] = row.map((cell) => cell.trim());
    const matches = employees.filter(({ name }) => name === person);
    const allowance = allowances.find(({ name }) => name === label);
    const money = amount ? parseYenInput(amount) : null;
    if (row.length !== 3 || matches.length !== 1 || !allowance || money === null) {
      errors.push(`${index + 2} 行目の従業員名・変動の項目・金額を確かめてください`);
      continue;
    }
    const employeeId = matches[0]!.id;
    const key = `${employeeId}:${allowance.id}`;
    if (used.has(key)) {
      errors.push(`${index + 2} 行目の従業員と項目が重複しています`);
      continue;
    }
    used.add(key);
    values.push({ employeeId, allowanceId: allowance.id, amount: money.toString() });
  }
  return { errors, values: errors.length ? [] : values };
}
