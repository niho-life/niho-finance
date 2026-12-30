import { findTemplateAccount } from "./chart-template";
import type { RuleSign, SuggestAccount } from "./suggest";

interface DictionaryEntry {
  label: string;
  words: string[];
  /** Words that match only as the whole description. */
  exact?: string[];
  not?: string[];
  direction: RuleSign;
  accountCode: string;
  fallbackCode?: string;
  /** The text does not tell the tax category (exempt, reduced, foreign): the user chooses it. */
  taxUnclear?: boolean;
}

// Professional fees are left out: the amount paid can be net of the income tax withheld.
const outgoing: Omit<DictionaryEntry, "direction">[] = [
  {
    label: "電気",
    words: ["電気", "デンキ"],
    not: [
      "家電",
      "カデン",
      "電器",
      "電機",
      "量販",
      "リヨウハン",
      "電気店",
      "デンキテン",
      "デンキカン",
      "デンキホンテン",
      "デンキ本店",
      "デンキ支店",
      "デンキシテン",
      "デンキ電機",
      "デンキショウテン",
      "デンキ商店",
      "デンキ量販",
      "デンキショップ",
      "デンキ館",
      "デンキ電器",
      "デンキストア",
      "デンキセンター",
      "デンキ屋",
      "デンキヤ",
      "デンキ販売",
      "デンキハンバイ",
      "デンキ工事",
      "デンキコウジ",
    ],
    accountCode: "5310",
  },
  { label: "電力", words: ["電力", "デンリョク"], accountCode: "5310" },
  {
    label: "ガス",
    words: ["ガス"],
    not: [
      "ガス釜",
      "ガス亭",
      "ガス屋台",
      "ガス食",
      "ガス軒",
      "ガス店",
      "ガス酒",
      "ガス厨房",
      "ガスコンロ",
      "ガス器具",
      "ガス工事",
      "ガス設備",
      "ガス灯",
      "ガス燈",
      "ガス火",
      "ガス台",
      "ガスボンベ",
      "ガスレンジ",
      "カフェ",
      "喫茶",
      "食堂",
      "酒場",
      "居酒屋",
      "焼肉",
      "焼き",
      "レストラン",
      "ラーメン",
      "ビストロ",
      "ダイニング",
      "バー",
      "料理",
      "食事",
      "飲食",
      "ベーカリー",
      "キッチン",
      "シヨクドウ",
      "イザカヤ",
      "ヤキニク",
      "スシ",
      "寿司",
      "パン",
      "グリル",
    ],
    accountCode: "5310",
  },
  {
    label: "水道",
    words: ["水道", "スイドウ", "下水道", "ゲスイドウ"],
    not: ["水道工事", "スイドウコウジ"],
    accountCode: "5310",
  },
  { label: "電話", words: ["電話", "デンワ", "携帯", "ケイタイ"], accountCode: "5320" },
  {
    label: "通信",
    words: ["通信", "ツウシン", "インターネット", "プロバイダ"],
    accountCode: "5320",
  },
  { label: "サーバー", words: ["サーバー", "サーバ"], accountCode: "5320", taxUnclear: true },
  {
    label: "郵便",
    words: ["郵便", "ユウビン"],
    not: ["郵便局貯金", "ユウビンチヨキン"],
    accountCode: "5320",
  },
  {
    label: "手数料",
    words: [
      "振込手数料",
      "フリコミテスウリョウ",
      "口座振替手数料",
      "コウザフリカエテスウリョウ",
      "引出手数料",
      "ヒキダシテスウリョウ",
      "時間外手数料",
      "ジカンガイテスウリョウ",
      "ATM手数料",
      "ATMテスウリョウ",
    ],
    exact: ["手数料", "テスウリョウ"],
    accountCode: "5400",
  },
  { label: "利息", words: ["利息", "リソク"], accountCode: "5500" },
  {
    label: "家賃",
    words: ["家賃", "ヤチン", "賃料", "チンリョウ", "地代", "ジダイ"],
    not: ["時代", "ジダイゲキ"],
    accountCode: "5300",
    taxUnclear: true,
  },
  {
    label: "車両",
    words: ["駐車場", "チュウシャジョウ", "ガソリン", "給油", "キュウユ"],
    accountCode: "5345",
    fallbackCode: "5360",
  },
  {
    label: "車両",
    words: ["軽油", "ケイユ", "車検", "シャケン"],
    accountCode: "5345",
    fallbackCode: "5360",
    taxUnclear: true,
  },
  {
    label: "交通",
    words: [
      "タクシー",
      "鉄道",
      "テツドウ",
      "電鉄",
      "デンテツ",
      "地下鉄",
      "チカテツ",
      "高速道路",
      "コウソクドウロ",
      "ETC",
    ],
    accountCode: "5360",
  },
  { label: "航空", words: ["航空", "コウクウ"], accountCode: "5360", taxUnclear: true },
  {
    label: "配送",
    words: ["宅配便", "タクハイビン", "配送", "ハイソウ", "運送", "ウンソウ"],
    accountCode: "5120",
    fallbackCode: "5400",
  },
  {
    label: "保険",
    words: [
      "損害保険",
      "ソンガイホケン",
      "火災保険",
      "カサイホケン",
      "自動車保険",
      "ジドウシャホケン",
      "保険料",
      "ホケンリョウ",
    ],
    // A part of life insurance can be an asset.
    not: ["生命", "セイメイ"],
    accountCode: "5450",
  },
  { label: "書籍", words: ["書店", "ショテン", "書籍", "ショセキ"], accountCode: "5420" },
  { label: "新聞", words: ["新聞", "シンブン"], accountCode: "5420", taxUnclear: true },
  {
    label: "印紙",
    words: ["印紙", "インシ"],
    not: ["印刷", "インシヨク", "インシユ"],
    accountCode: "5440",
  },
  { label: "自動車税", words: ["自動車税", "ジドウシャゼイ"], accountCode: "5440" },
  {
    label: "リース",
    words: ["リース"],
    not: [
      "リリース",
      "フリース",
      "クリース",
      "グリース",
      "ポリース",
      "リースリング",
      "リースト",
      "リースフラワー",
      "リース飾り",
      "リース制作",
      "リースカフェ",
      "リース屋",
      "花リース",
      "クリスマス",
      "フラワー",
      "リース作り",
      "リース教室",
    ],
    accountCode: "5305",
    fallbackCode: "5300",
  },
  { label: "広告", words: ["広告", "コウコク"], accountCode: "5350", taxUnclear: true },
  { label: "研修", words: ["研修", "ケンシュウ", "セミナー"], accountCode: "5425" },
  { label: "採用", words: ["求人", "キュウジン", "採用", "サイヨウ"], accountCode: "5435" },
  {
    label: "会費",
    words: ["年会費", "ネンカイヒ", "会費", "カイヒ"],
    accountCode: "5430",
    taxUnclear: true,
  },
  { label: "文具", words: ["文具", "ブング", "事務用品", "ジムヨウヒン"], accountCode: "5330" },
];

const largeKana = (text: string) =>
  text
    .toLowerCase()
    .replace(
      /[ャュョッァィゥェォ]/gu,
      (kana) => "ヤユヨツアイウエオ"["ャュョッァィゥェォ".indexOf(kana)]!,
    );

const entries: DictionaryEntry[] = [
  ...outgoing.map((entry) => ({ ...entry, direction: "out" as const })),
  { label: "利息", words: ["利息", "リソク"], direction: "in", accountCode: "4500" },
];
const dictionary = entries.map((entry) => ({
  ...entry,
  words: entry.words.map(largeKana),
  exact: entry.exact?.map(largeKana),
  not: entry.not?.map(largeKana),
}));

const excluded =
  /法人税|消費税|所得税|住民税|事業税|固定資産税|源泉税|国税|地方税|納税|税金|ホウジンゼイ|シヨウヒゼイ|シヨトクゼイ|ジユウミンゼイ|ジギヨウゼイ|コテイシサンゼイ|ゲンセンゼイ|コクゼイ|チホウゼイ|ノウゼイ|ゼイキン|給与|給料|賞与|キユウヨ|キユウリヨウ|シヨウヨ|借入|返済|カリイレ|ヘンサイ|元利|ガンリ|ローン|年金|ネンキン|(?:社会|健康|雇用|労働|介護|国民|シヤカイ|ケンコウ|コヨウ|ロウドウ|カイゴ|コクミン)(?:保険|ホケン)(?!労務士|ロウムシ)|社保|シヤホ|国保|コクホ|厚生保険|コウセイホケン|労災保険|ロウサイホケン|社会保険料|シヤカイホケンリヨウ/u;

function matches(key: string, word: string): boolean {
  if (word === "デンキ" && /[ァ-ヶー]デンキ$/u.test(key)) return false;
  if (word === "ガス") {
    return /ガス(?=$|[^ァ-ヶー]|リヨウ|ダイ|キン|シハライ|コウザ|フリカエ|フリコミ|セイキユウ|ジギヨウ|ガイシヤ)/u.test(
      key,
    );
  }
  if (!/[a-z]/u.test(word)) return key.includes(word);
  return new RegExp(`(?:^|[^a-z])${word}(?![a-z])`, "u").test(key);
}

export function isCashWithdrawal(key: string): boolean {
  if (excluded.test(largeKana(key)) || /手数料|テスウリ[ョヨ]ウ|fee/u.test(key)) return false;
  return ["atm", "現金", "引出", "ゲンキン"].filter((word) => matches(key, word)).length >= 2;
}

// The input is already a descriptionKey.
export function dictionaryAccount(
  key: string,
  direction: RuleSign,
  accounts: ReadonlyMap<string, SuggestAccount>,
): { accountId: string; label: string; taxUnclear: boolean } | null {
  const text = largeKana(key);
  if (excluded.test(text)) return null;
  let best: DictionaryEntry | undefined;
  let length = 0;
  let ambiguous = false;
  for (const entry of dictionary) {
    if (entry.direction !== direction || entry.not?.some((word) => text.includes(word))) continue;
    for (const word of [...entry.words, ...(entry.exact?.includes(text) ? [text] : [])]) {
      if (word.length < length || !matches(text, word)) continue;
      if (word.length > length) {
        best = entry;
        length = word.length;
        ambiguous = false;
      } else if (entry.accountCode !== best?.accountCode) {
        ambiguous = true;
      }
    }
  }
  if (!best || ambiguous) return null;
  for (const code of [best.accountCode, best.fallbackCode]) {
    if (!code) continue;
    const account = [...accounts.values()].find((item) => item.code === code && item.isActive);
    const template = findTemplateAccount(code);
    if (
      account &&
      template &&
      account.kind === template.kind &&
      (account.standardChart ||
        (account.name === template.name && account.group === template.group))
    )
      return {
        accountId: account.id,
        label: best.label,
        taxUnclear: best.taxUnclear === true,
      };
  }
  return null;
}
