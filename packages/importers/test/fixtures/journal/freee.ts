/**
 * Files in the shape freee 会計 writes them. The headers are the ones of real exports; every name and
 * amount is made up.
 */
const sideColumns = [
  "勘定科目",
  "決算書表示名",
  "勘定科目ショートカット１",
  "勘定科目ショートカット２",
  "金額",
  "税区分",
  "税金額",
  "内税・外税",
  "税率",
  "軽減税率有無",
  "取引先コード",
  "取引先名",
  "取引先ショートカット１",
  "取引先ショートカット２",
  "品目",
  "品目ショートカット１",
  "品目ショートカット２",
  "補助科目名",
  "補助科目ショートカット１",
  "補助科目ショートカット２",
  "部門",
  "部門ショートカット１",
  "部門ショートカット２",
  "メモ",
  "メモショートカット１",
  "メモショートカット２",
  "セグメント１",
  "セグメント１ショートカット１",
  "セグメント１ショートカット２",
  "セグメント２",
  "セグメント２ショートカット１",
  "セグメント２ショートカット２",
  "セグメント３",
  "セグメント３ショートカット１",
  "セグメント３ショートカット２",
  "備考",
];
const lastColumns = [
  "決算整理仕訳",
  "発行元",
  "作成日時",
  "更新日時",
  "承認状況(仕訳承認)",
  "申請者(仕訳承認)",
  "申請日時(仕訳承認)",
  "承認者(仕訳承認)",
  "承認日時(仕訳承認)",
  "作成者",
  "消費税経理処理方法",
  "取引ID",
  "口座振替ID",
  "振替伝票ID",
  "仕訳ID",
  "仕訳番号",
  "期末日取引フラグ",
  "取引支払日",
  "仕訳行番号",
  "仕訳行数",
  "レコード番号",
  "取引内容",
  "登録した方法",
  "経費精算 申請番号",
  "支払依頼 申請番号",
  "ファイル番号",
  "一次承認者(仕訳承認)",
  "一次承認日時(仕訳承認)",
];
const both = (["借方", "貸方"] as const).flatMap((side) => sideColumns.map((name) => side + name));
/** 仕訳帳 › CSVテンプレートでエクスポート › freee汎用形式 */
export const freeeHeader = ["No", "取引日", "管理番号", ...both, ...lastColumns];
/** 仕訳帳 › CSV・PDFエクスポート › （新）CSV */
export const freeeNewCsvHeader = freeeHeader
  .filter((name) => !name.includes("補助科目"))
  .map((name) => name.replace(/(勘定科目ショートカット２)$/, "$1（勘定科目コード）"));

const csv = (rows: readonly (readonly string[])[]) =>
  rows.map((row) => row.map((cell) => `"${cell}"`).join(",")).join("\n");

export type FreeeRow = Readonly<Record<string, string>>;
export function freeeJournal(rows: readonly FreeeRow[], header = freeeHeader) {
  for (const name of rows.flatMap((row) => Object.keys(row)))
    if (!freeeHeader.includes(name)) throw new Error(`freee has no column ${name}`);
  return csv([header, ...rows.map((row) => header.map((name) => row[name] ?? ""))]);
}

type Amounts = readonly [opening: number, debit: number, credit: number, closing: number];
type TrialRow = readonly [name: string, amounts?: Amounts];
/** 試算表 › CSV・PDFエクスポート › 貸借対照表. A row without amounts is a heading. */
export function freeeBalanceSheet(rows: readonly TrialRow[]) {
  return csv([
    ["試算表：貸借対照表_架空商店（期間：2026年04月～2027年03月、表示単位：円、消費税：税込）"],
    ["勘定科目コード", "", "2026年-期首", "借方金額", "貸方金額", "2027年-03月31日", "構成比"],
    ...rows.map(([name, amounts]) => ["", name, ...(amounts ?? ["", "", "", ""]).map(String), ""]),
  ]);
}
/** The same for 損益計算書, which has no opening column. */
export function freeeIncomeStatement(rows: readonly TrialRow[]) {
  return csv([
    ["試算表：損益計算書_架空商店（期間：2026年04月～2027年03月、表示単位：円、消費税：税込）"],
    ["勘定科目コード", "", "借方金額", "貸方金額", "2027年-03月31日", "構成比"],
    ...rows.map(([name, amounts]) => [
      "",
      name,
      ...(amounts?.slice(1) ?? ["", "", ""]).map(String),
      "",
    ]),
  ]);
}

const outOfScope = "対象外";
/**
 * A sale, a purchase without a qualified invoice in two rows, one with neither 備考 nor 取引先, and a
 * return. `apart`: 税抜経理, the balances without the tax.
 */
export function freeeBook(apart: boolean) {
  const cash = (amount: number) => ({
    貸方勘定科目: "現金",
    貸方金額: String(amount),
    貸方税区分: outOfScope,
    貸方税金額: "0",
  });
  const journal = freeeJournal([
    {
      取引日: "2026/04/10",
      決算整理仕訳: "0",
      仕訳番号: "1",
      仕訳ID: "9001",
      借方勘定科目: "売掛金",
      借方金額: "11000",
      借方税区分: outOfScope,
      借方税金額: "0",
      借方取引先名: "架空工房",
      借方補助科目名: "架空工房",
      貸方勘定科目: "売上高",
      貸方金額: "11000",
      貸方税区分: "課税売上10%",
      貸方税金額: "1000",
      貸方取引先名: "架空工房",
      貸方品目: "制作",
      貸方備考: "4月分の制作",
    },
    {
      取引日: "2026/11/20",
      仕訳ID: "9002",
      借方勘定科目: "消耗品費",
      借方金額: "2200",
      借方税区分: "課対仕入（控70）10%",
      借方税金額: "140",
      借方取引先名: "架空商会",
      ...cash(3280),
    },
    {
      取引日: "2026/11/20",
      仕訳ID: "9002",
      借方勘定科目: "会議費",
      借方金額: "1080",
      借方税区分: "課対仕入（控70）8%（軽）",
      借方税金額: "56",
      借方取引先名: "架空商会",
    },
    {
      取引日: "2026/12/01",
      仕訳ID: "9003",
      借方勘定科目: "通信費",
      借方金額: "1100",
      借方税区分: "課対仕入10%",
      借方税金額: "100",
      ...cash(1100),
    },
    {
      取引日: "2027/03/31",
      仕訳番号: "4",
      仕訳ID: "9004",
      決算整理仕訳: "1",
      借方勘定科目: "売上高",
      借方金額: "1100",
      借方税区分: "課税売返10%",
      借方税金額: "100",
      借方備考: "値引",
      貸方勘定科目: "売掛金",
      貸方金額: "1100",
      貸方税区分: outOfScope,
      貸方税金額: "0",
    },
  ]);
  // freee writes the credited 70% of the tax without an invoice: 140 of 200 and 56 of 80.
  const [supplies, meeting, phone] = apart ? [2060, 1024, 1000] : [2200, 1080, 1100];
  const [sales, returned] = apart ? [10000, 1000] : [11000, 1100];
  const expenses = supplies + meeting + phone;
  const profit = sales - returned - expenses;
  const inputTax = apart ? 296 : 0;
  const balanceSheet = freeeBalanceSheet([
    ["資産の部"],
    ["流動資産"],
    ["現金・預金"],
    ["現金", [50000, 0, 4380, 45620]],
    ["現金・預金 計", [50000, 0, 4380, 45620]],
    ["売上債権"],
    ["売掛金", [0, 11000, 1100, 9900]],
    ["売上債権 計", [0, 11000, 1100, 9900]],
    ["有価証券"],
    ["有価証券 計", [0, 0, 0, 0]],
    ["他流動資産"],
    ...(apart ? ([["仮払消費税", [0, 296, 0, 296]]] as const) : []),
    ["複合", [0, 500, 500, 0]],
    ["他流動資産 計", [0, 500 + inputTax, 500, inputTax]],
    ["資産 合計", [50000, 11500 + inputTax, 5980, 55520 + inputTax]],
    ["負債の部"],
    ...(apart ? ([["仮受消費税", [0, 100, 1000, 900]]] as const) : []),
    ["純資産の部"],
    ["資本金"],
    ["資本金", [50000, 0, 0, 50000]],
    ["資本金 計", [50000, 0, 0, 50000]],
    ["当期純損益金額", [0, returned + expenses, sales, profit]],
  ]);
  const incomeStatement = freeeIncomeStatement([
    ["売上高"],
    ["売上高", [0, returned, sales, sales - returned]],
    ["売上高 計", [0, returned, sales, sales - returned]],
    ["売上総利益", [0, returned, sales, sales - returned]],
    ["販売費及び一般管理費"],
    ["消耗品費", [0, supplies, 0, supplies]],
    ["会議費", [0, meeting, 0, meeting]],
    ["通信費", [0, phone, 0, phone]],
    ["販売費及び一般管理費 計", [0, expenses, 0, expenses]],
    ["営業利益", [0, returned + expenses, sales, profit]],
  ]);
  return { journal, balanceSheet, incomeStatement };
}
