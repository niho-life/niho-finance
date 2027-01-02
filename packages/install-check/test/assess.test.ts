import { expect, it } from "vitest";
import { assess, type ServerReport, type Answers, type Status } from "../src/assess";

const report: ServerReport = {
  tool: "niho-install-check",
  schema: 1,
  os: "Linux",
  arch: "x86_64",
  docker: "ok",
  composeMajor: 2,
  memoryMiB: 3700,
  freeDiskMiB: 10240,
  clock: "synced",
  updates: "active",
  registry: "reachable",
  url: "ok",
  issuer: "ok",
};
const answers: Answers = {
  place: "server",
  url: "yes",
  signIn: "google",
  roster: "screen",
  data: "none",
  screen: "link",
  engineer: "inside",
};
it("未回答はすべて unknown で、直す人には判定を付けない", () => {
  const result = assess({}, report);
  expect(result.overall).toBe("unknown");
  expect(result.findings).toHaveLength(6);
  for (const item of result.findings)
    expect(item).toMatchObject({ status: "unknown", text: "まだ答えていません。" });
});
it("サーバーを選んだときだけ確認を表示する", () => {
  for (const place of ["shared", "none", undefined] as const)
    expect(assess({ place }, report).findings).toHaveLength(6);
  const missing = assess(answers, null);
  expect(missing.findings).toHaveLength(6);
  expect(missing.findings[0]).toMatchObject({
    status: "unknown",
    text: "サーバーの確認の結果がまだありません。",
    action: { who: "self", text: "check-server.sh を動かして、結果を貼り付ける" },
  });
});
type Rule = [string, Status, string, ("server" | "self" | "system")?, string?];
function check(input: Answers, server: ServerReport, [title, status, text, who, task]: Rule) {
  const item = assess(input, server).findings.find((f) => f.title === title);
  expect(item).toMatchObject({ status, text });
  expect(item?.action).toEqual(who ? { who, text: task } : undefined);
}
it.each<[Answers, ...Rule]>([
  [
    { place: "shared" },
    "置き場所",
    "blocked",
    "共用のレンタルサーバーでは Docker を動かせません。",
    "server",
    "部品だけを、Docker を動かせる別のサーバーに置く。今のシステムはそのまま使えます",
  ],
  [
    { place: "none" },
    "置き場所",
    "unknown",
    "置く場所が決まっていません。",
    "server",
    "Docker を動かせるサーバーを用意する",
  ],
  [{ url: "yes" }, "画面の URL", "ready", "https の URL で開けます。"],
  [
    { url: "no" },
    "画面の URL",
    "unknown",
    "https の URL がまだありません。",
    "server",
    "サブドメインと証明書を用意する",
  ],
  [
    { signIn: "google" },
    "ログイン",
    "setting",
    "Google のアカウントでログインします。",
    "server",
    "Google の管理画面で、ログインの設定を作る",
  ],
  [
    { signIn: "microsoft" },
    "ログイン",
    "setting",
    "Microsoft 365 のアカウントでログインします。",
    "server",
    "Microsoft 365 の管理画面で、ログインの設定を作る",
  ],
  [
    { signIn: "system" },
    "ログイン",
    "work",
    "自社のシステムのログインを、そのまま使います。",
    "system",
    "自社のシステムのサーバーに、ログインを引き継ぐ処理を足す",
  ],
  [
    { signIn: "iap" },
    "ログイン",
    "setting",
    "手前の認証を使います。",
    "server",
    "認証の宛先を部品に設定する",
  ],
  [
    { signIn: "undecided" },
    "ログイン",
    "unknown",
    "ログインの方法が決まっていません。",
    "self",
    "Google か Microsoft 365 のアカウントを使うかを決める",
  ],
  [{ roster: "screen" }, "従業員の名簿", "ready", "画面で登録します。"],
  [
    { roster: "csv" },
    "従業員の名簿",
    "setting",
    "CSV で登録します。",
    "self",
    "従業員の CSV を用意する",
  ],
  [
    { roster: "api" },
    "従業員の名簿",
    "work",
    "自社のシステムから API で登録します。",
    "system",
    "従業員の登録・変更・退職を API で送る処理を足す",
  ],
  [{ data: "none" }, "データの受け取り", "ready", "部品の中だけで使います。"],
  [
    { data: "csv" },
    "データの受け取り",
    "setting",
    "CSV で受け取ります。",
    "self",
    "受け取る側の CSV の形を確かめる",
  ],
  [
    { data: "api" },
    "データの受け取り",
    "work",
    "自社のシステムへ自動で渡します。",
    "system",
    "API か変化の知らせを受け取る処理を足す",
  ],
])("回答 %o", (input, ...rule) => check(input, report, rule));

it.each(["google", "microsoft", "system", "iap", "undecided", undefined] as const)(
  "画面の置き方とログイン %s",
  (signIn) => {
    check({ signIn, screen: "link" }, report, [
      "画面の置き方",
      "ready",
      "自社の画面からリンクで開きます。",
    ]);
    check({ signIn, screen: "embed-other-site" }, report, [
      "画面の置き方",
      "blocked",
      "別のドメインの画面には埋め込めません。",
      "self",
      "リンクで開く形に変えるか、同じドメインの下に置く",
    ]);
    const same: Rule =
      signIn === "system"
        ? [
            "画面の置き方",
            "work",
            "自社の画面の中に表示します。",
            "system",
            "部品を表示する枠を画面に足す",
          ]
        : signIn === "google" || signIn === "microsoft"
          ? [
              "画面の置き方",
              "blocked",
              "Google・Microsoft 365 のログインは、埋め込んだ画面では開けません。",
              "self",
              "リンクで開く形か、自社のシステムのログインを使う形に変える",
            ]
          : ["画面の置き方", "unknown", "ログインの方法が決まると判定できます。"];
    check({ signIn, screen: "embed-same-site" }, report, same);
    expect(
      assess({ place: "server", signIn }, report).findings.some((f) => f.key === "issuer"),
    ).toBe(signIn === "google" || signIn === "microsoft");
  },
);
it.each<[Partial<ServerReport>, ...Rule]>([
  [{ arch: "x86_64" }, "OS", "ready", "Linux で動いています。"],
  [{ arch: "amd64" }, "OS", "ready", "Linux で動いています。"],
  [{ arch: "arm64" }, "OS", "ready", "Linux で動いています。"],
  [{ arch: "aarch64" }, "OS", "ready", "Linux で動いています。"],
  [
    { os: "Darwin" },
    "OS",
    "unknown",
    "この OS での動作は確かめていません。",
    "self",
    "Linux のサーバーを使うか、試しに動かして確かめる",
  ],
  [
    { arch: "i686" },
    "OS",
    "unknown",
    "この OS での動作は確かめていません。",
    "self",
    "Linux のサーバーを使うか、試しに動かして確かめる",
  ],
  [{}, "Docker", "ready", "Docker を使えます。"],
  [
    { docker: "missing" },
    "Docker",
    "work",
    "Docker が入っていません。",
    "server",
    "Docker を入れる",
  ],
  [
    { docker: "denied" },
    "Docker",
    "work",
    "Docker を動かす権限がありません。",
    "server",
    "使う人に権限を付ける",
  ],
  [
    { docker: "not_responding" },
    "Docker",
    "work",
    "Docker が応答しません。",
    "server",
    "Docker を起動する",
  ],
  [
    { composeMajor: null },
    "Docker",
    "work",
    "Docker Compose 2 以上がありません。",
    "server",
    "Docker Compose を入れる",
  ],
  [
    { composeMajor: 1 },
    "Docker",
    "work",
    "Docker Compose 2 以上がありません。",
    "server",
    "Docker Compose を入れる",
  ],
  [{}, "メモリ", "ready", "足りる見込みです。"],
  [
    { memoryMiB: 3699 },
    "メモリ",
    "ready",
    "作成済みのイメージを入れるなら足りる見込みです。サーバーで作り直すなら 4 GB 以上が要ります。",
  ],
  [
    { memoryMiB: 1800 },
    "メモリ",
    "ready",
    "作成済みのイメージを入れるなら足りる見込みです。サーバーで作り直すなら 4 GB 以上が要ります。",
  ],
  [
    { memoryMiB: 1799 },
    "メモリ",
    "unknown",
    "足りない可能性があります。",
    "server",
    "メモリを 2 GB 以上（サーバーで作り直すなら 4 GB 以上）にする",
  ],
  [
    { memoryMiB: null },
    "メモリ",
    "unknown",
    "確認できませんでした。",
    "server",
    "メモリが 2 GB 以上（サーバーで作り直すなら 4 GB 以上）あるか確かめる",
  ],
  [{}, "空き容量", "ready", "足りる見込みです。"],
  [
    { freeDiskMiB: 10239 },
    "空き容量",
    "ready",
    "作成済みのイメージを入れるなら足りる見込みです。サーバーで作り直すなら 10 GB 以上が要ります。",
  ],
  [
    { freeDiskMiB: 8191 },
    "空き容量",
    "unknown",
    "足りない可能性があります。",
    "server",
    "空き容量を 8 GB 以上（サーバーで作り直すなら 10 GB 以上）にする",
  ],
  [
    { freeDiskMiB: null },
    "空き容量",
    "unknown",
    "確認できませんでした。",
    "server",
    "空き容量が 8 GB 以上（サーバーで作り直すなら 10 GB 以上）あるか確かめる",
  ],
  [{}, "時計", "ready", "時刻が合っています。"],
  [
    { clock: "unknown" },
    "時計",
    "unknown",
    "時刻合わせを確認できませんでした。",
    "server",
    "時刻の自動合わせを入にする",
  ],
  [
    { clock: "unsynced" },
    "時計",
    "unknown",
    "時刻合わせを確認できませんでした。",
    "server",
    "時刻の自動合わせを入にする",
  ],
  [{}, "外への通信", "ready", "部品を取りに行けます。"],
  [
    { registry: "unreachable" },
    "外への通信",
    "work",
    "部品を取りに行けません。",
    "server",
    "Docker Hub と npm への通信を許可する",
  ],
  [
    { registry: "unknown" },
    "外への通信",
    "unknown",
    "確認できませんでした。",
    "server",
    "curl を入れてもう一度確かめる",
  ],
  [{}, "URL の証明書", "ready", "証明書は有効です。"],
  [{ url: "dns" }, "URL の証明書", "work", "URL の名前が引けません。", "server", "DNS を設定する"],
  [{ url: "tls" }, "URL の証明書", "work", "証明書が無効です。", "server", "証明書を直す"],
  [
    { url: "no_answer" },
    "URL の証明書",
    "unknown",
    "まだ応答がありません。",
    "self",
    "置いたあとに --url を付けてもう一度確かめる",
  ],
  [
    { url: "not_checked" },
    "URL の証明書",
    "unknown",
    "確認していません。",
    "self",
    "置いたあとに --url を付けてもう一度確かめる",
  ],
  [{}, "ログインの発行元", "ready", "発行元に届きます。"],
  [
    { issuer: "failed" },
    "ログインの発行元",
    "work",
    "発行元に届きません。",
    "server",
    "発行元への通信を許可する",
  ],
  [
    { issuer: "not_checked" },
    "ログインの発行元",
    "unknown",
    "確認していません。",
    "self",
    "--issuer を付けてもう一度確かめる",
  ],
])("サーバー %o %s", (change, ...rule) => check(answers, { ...report, ...change }, rule));
it("サーバーの結果があれば、置き場所を使えると言わず、サーバーの項目だけを出す", () => {
  const { overall, findings } = assess(answers, { ...report, docker: "missing" });
  expect(overall).toBe("work");
  expect(findings.map((item) => item.title)).not.toContain("置き場所");
  expect(findings[0]).toMatchObject({ title: "OS" });
});
it("最も重い判定を選ぶ", () => {
  expect(assess(answers, report).overall).toBe("setting");
  expect(assess({ ...answers, url: "no" }, report).overall).toBe("unknown");
  expect(assess({ ...answers, url: "no", data: "api" }, report).overall).toBe("work");
  expect(assess({ ...answers, url: "no", data: "api", place: "shared" }, report).overall).toBe(
    "blocked",
  );
  expect(assess(answers, report).findings.filter((f) => f.status === "ready")).toHaveLength(13);
});
it("自社の作業があり、直す人がいないときだけ案内する", () => {
  for (const engineer of ["inside", "vendor", "none", undefined] as const) {
    expect(assess({ ...answers, engineer, roster: "api" }, report).needsEngineer).toBe(
      engineer === "none",
    );
    expect(assess({ ...answers, engineer }, { ...report, docker: "missing" }).needsEngineer).toBe(
      false,
    );
  }
});
