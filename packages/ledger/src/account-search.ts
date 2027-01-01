import { normalizeText } from "./description-key";

const uses: Record<string, string> = {
  5000: "仕入・商品・材料",
  5100: "外注・制作・デザイン",
  5110: "業務委託・フリーランス",
  5120: "送料・宅配・宅急便・配送・梱包・段ボール",
  5215: "アルバイト・パート",
  5230: "健康診断・慶弔・お茶・常備薬・社員旅行",
  5300: "家賃・賃料・事務所・倉庫・月極駐車場・共益費",
  5305: "リース・レンタル・複合機",
  5310: "電気・ガス・水道・灯油",
  5320: "電話・携帯・スマホ・インターネット・Wi-Fi・回線・切手・郵便・はがき・郵送・レターパック・サーバー・ドメイン",
  5325: "サブスク・クラウド・アプリ・ソフト・ライセンス",
  5330: "文房具・事務用品・コピー用紙・インク・トナー・電池・パソコン・備品・洗剤・工具・名刺",
  5340: "修理・補修・メンテナンス・工事",
  5350: "広告・宣伝・チラシ・看板・ホームページ・パンフレット・展示会・ポスター・名刺",
  5360: "電車・バス・タクシー・新幹線・飛行機・航空券・宿泊・ホテル・出張・駐車場・コインパーキング・高速道路・ETC・ガソリン・定期券・レンタカー・交通費",
  5370: "会議・打ち合わせ・打合せ・カフェ・コーヒー・弁当・会議室・飲み物",
  5380: "接待・贈答・手土産・お中元・お歳暮・香典・祝儀・飲み会・会食・ゴルフ",
  5400: "振込手数料・決済手数料・代引き・仲介手数料",
  5410: "税理士・弁護士・司法書士・社労士・行政書士・顧問料",
  5420: "本・書籍・雑誌・電子書籍",
  5425: "研修・セミナー・講習・受講",
  5430: "会費・年会費・商工会・組合・町内会",
  5435: "求人・採用",
  5440: "印紙・収入印紙・税金・固定資産税・自動車税・証明書・住民票",
  5450: "保険・火災保険・自動車保険",
  5455: "寄付・寄附・募金",
  5490: "ゴミ・廃棄・クリーニング",
};

function fold(text: string) {
  return normalizeText(text).replace(/[ァ-ヶ]/g, (kana) =>
    String.fromCharCode(kana.charCodeAt(0) - 0x60),
  );
}

export function matchesAccountSearch(
  account: { code: string; name: string },
  note: string | null | undefined,
  query: string,
) {
  const needle = fold(query);
  if (fold(`${account.name} ${note ?? ""}`).includes(needle)) return true;
  return (
    uses[account.code]?.split("・").some((word) => {
      const term = fold(word);
      return term.includes(needle) || (term.length >= 2 && needle.includes(term));
    }) ?? false
  );
}
