import type { ServerReport } from "./server-report";
export type { ServerReport } from "./server-report";

export type Status = "ready" | "setting" | "work" | "unknown" | "blocked";
export type Answers = {
  place?: "server" | "shared" | "none";
  url?: "yes" | "no";
  signIn?: "google" | "microsoft" | "system" | "iap" | "undecided";
  roster?: "screen" | "csv" | "api";
  data?: "none" | "csv" | "api";
  screen?: "link" | "embed-same-site" | "embed-other-site";
  engineer?: "inside" | "vendor" | "none";
};
export type Finding = {
  key: string;
  title: string;
  status: Status;
  text: string;
  action?: { who: "system" | "server" | "self"; text: string };
};

type Decision = Omit<Finding, "key" | "title">;
function decision(
  status: Status,
  text: string,
  who?: "system" | "server" | "self",
  action?: string,
): Decision {
  return who && action ? { status, text, action: { who, text: action } } : { status, text };
}
const unanswered = decision("unknown", "まだ答えていません。");
const missingReport = decision(
  "unknown",
  "サーバーの確認の結果がまだありません。",
  "self",
  "check-server.sh を動かして、結果を貼り付ける",
);

function answer<T extends string>(value: T | undefined, choices: Record<T, Decision>): Decision {
  return value === undefined ? unanswered : choices[value];
}

const accountLogin = (name: "Google" | "Microsoft 365") =>
  decision(
    "setting",
    name + " のアカウントでログインします。",
    "server",
    name + " の管理画面で、ログインの設定を作る",
  );

function screen({ screen, signIn }: Answers): Decision {
  switch (screen) {
    case undefined:
      return unanswered;
    case "link":
      return decision("ready", "自社の画面からリンクで開きます。");
    case "embed-other-site":
      return decision(
        "blocked",
        "別のドメインの画面には埋め込めません。",
        "self",
        "リンクで開く形に変えるか、同じドメインの下に置く",
      );
    case "embed-same-site":
      switch (signIn) {
        case "google":
        case "microsoft":
          return decision(
            "blocked",
            "Google・Microsoft 365 のログインは、埋め込んだ画面では開けません。",
            "self",
            "リンクで開く形か、自社のシステムのログインを使う形に変える",
          );
        case "system":
          return decision(
            "work",
            "自社の画面の中に表示します。",
            "system",
            "部品を表示する枠を画面に足す",
          );
        case "iap":
        case "undecided":
        case undefined:
          return decision("unknown", "ログインの方法が決まると判定できます。");
      }
  }
}

function docker({ docker, composeMajor }: ServerReport): Decision {
  switch (docker) {
    case "missing":
      return decision("work", "Docker が入っていません。", "server", "Docker を入れる");
    case "denied":
      return decision(
        "work",
        "Docker を動かす権限がありません。",
        "server",
        "使う人に権限を付ける",
      );
    case "not_responding":
      return decision("work", "Docker が応答しません。", "server", "Docker を起動する");
    case "ok":
      return composeMajor !== null && composeMajor >= 2
        ? decision("ready", "Docker を使えます。")
        : decision(
            "work",
            "Docker Compose 2 以上がありません。",
            "server",
            "Docker Compose を入れる",
          );
  }
}

interface Need {
  name: "メモリ" | "空き容量";
  /** Runs the image that was delivered ready-made. */
  use: { gb: number; mib: number };
  /** Also builds the image on the same server. */
  build: { gb: number; mib: number };
}

/** One feature alone, measured on four apps (28 §3.2). The OS keeps a part: a "2 GB" server reports about 1,900 MiB. */
const MEMORY: Need = {
  name: "メモリ",
  use: { gb: 2, mib: 1800 },
  build: { gb: 4, mib: 3700 },
};
const FREE_DISK: Need = {
  name: "空き容量",
  use: { gb: 8, mib: 8 * 1024 },
  build: { gb: 10, mib: 10 * 1024 },
};

function capacity(value: number | null, { name, use, build }: Need): Decision {
  if (value === null)
    return decision(
      "unknown",
      "確認できませんでした。",
      "server",
      `${name}が ${use.gb} GB 以上（サーバーで作り直すなら ${build.gb} GB 以上）あるか確かめる`,
    );
  if (value < use.mib)
    return decision(
      "unknown",
      "足りない可能性があります。",
      "server",
      `${name}を ${use.gb} GB 以上（サーバーで作り直すなら ${build.gb} GB 以上）にする`,
    );
  if (value < build.mib)
    return decision(
      "ready",
      `作成済みのイメージを入れるなら足りる見込みです。サーバーで作り直すなら ${build.gb} GB 以上が要ります。`,
    );
  return decision("ready", "足りる見込みです。");
}

function finding(key: string, title: string, result: Decision): Finding {
  return { key, title, ...result };
}

function serverFindings(report: ServerReport, signIn: Answers["signIn"]): Finding[] {
  const supported =
    report.os === "Linux" && ["x86_64", "arm64", "aarch64", "amd64"].includes(report.arch);
  const retry = "置いたあとに --url を付けてもう一度確かめる";
  const findings = [
    finding(
      "os",
      "OS",
      supported
        ? decision("ready", "Linux で動いています。")
        : decision(
            "unknown",
            "この OS での動作は確かめていません。",
            "self",
            "Linux のサーバーを使うか、試しに動かして確かめる",
          ),
    ),
    finding("docker", "Docker", docker(report)),
    finding("memoryMiB", "メモリ", capacity(report.memoryMiB, MEMORY)),
    finding("freeDiskMiB", "空き容量", capacity(report.freeDiskMiB, FREE_DISK)),
    finding(
      "clock",
      "時計",
      report.clock === "synced"
        ? decision("ready", "時刻が合っています。")
        : decision(
            "unknown",
            "時刻合わせを確認できませんでした。",
            "server",
            "時刻の自動合わせを入にする",
          ),
    ),
    finding(
      "updates",
      "OS の自動更新",
      report.updates === "active"
        ? decision("ready", "自動更新のタイマーが動いています。")
        : decision(
            "unknown",
            "自動更新を確認できませんでした。",
            "server",
            "OS の自動更新を確認する",
          ),
    ),
    finding(
      "registry",
      "外への通信",
      answer(report.registry, {
        reachable: decision("ready", "部品を取りに行けます。"),
        unreachable: decision(
          "work",
          "部品を取りに行けません。",
          "server",
          "Docker Hub と npm への通信を許可する",
        ),
        unknown: decision(
          "unknown",
          "確認できませんでした。",
          "server",
          "curl を入れてもう一度確かめる",
        ),
      }),
    ),
    finding(
      "certificate",
      "URL の証明書",
      answer(report.url, {
        ok: decision("ready", "証明書は有効です。"),
        dns: decision("work", "URL の名前が引けません。", "server", "DNS を設定する"),
        tls: decision("work", "証明書が無効です。", "server", "証明書を直す"),
        no_answer: decision("unknown", "まだ応答がありません。", "self", retry),
        not_checked: decision("unknown", "確認していません。", "self", retry),
      }),
    ),
  ];
  if (signIn === "google" || signIn === "microsoft") {
    findings.push(
      finding(
        "issuer",
        "ログインの発行元",
        answer(report.issuer, {
          ok: decision("ready", "発行元に届きます。"),
          failed: decision("work", "発行元に届きません。", "server", "発行元への通信を許可する"),
          not_checked: decision(
            "unknown",
            "確認していません。",
            "self",
            "--issuer を付けてもう一度確かめる",
          ),
        }),
      ),
    );
  }
  return findings;
}

const weight: Record<Status, number> = { ready: 0, setting: 1, unknown: 2, work: 3, blocked: 4 };

export function assess(
  answers: Answers,
  report: ServerReport | null,
): { overall: Status; findings: Finding[]; needsEngineer: boolean } {
  const place = finding(
    "place",
    "置き場所",
    answer(answers.place, {
      server: missingReport,
      shared: decision(
        "blocked",
        "共用のレンタルサーバーでは Docker を動かせません。",
        "server",
        "部品だけを、Docker を動かせる別のサーバーに置く。今のシステムはそのまま使えます",
      ),
      none: decision(
        "unknown",
        "置く場所が決まっていません。",
        "server",
        "Docker を動かせるサーバーを用意する",
      ),
    }),
  );
  const findings = [
    // The server's own rows say whether the product fits there, so no row repeats it.
    ...(answers.place === "server" && report ? serverFindings(report, answers.signIn) : [place]),
    finding(
      "url",
      "画面の URL",
      answer(answers.url, {
        yes: decision("ready", "https の URL で開けます。"),
        no: decision(
          "unknown",
          "https の URL がまだありません。",
          "server",
          "サブドメインと証明書を用意する",
        ),
      }),
    ),
    finding(
      "signIn",
      "ログイン",
      answer(answers.signIn, {
        google: accountLogin("Google"),
        microsoft: accountLogin("Microsoft 365"),
        system: decision(
          "work",
          "自社のシステムのログインを、そのまま使います。",
          "system",
          "自社のシステムのサーバーに、ログインを引き継ぐ処理を足す",
        ),
        iap: decision("setting", "手前の認証を使います。", "server", "認証の宛先を部品に設定する"),
        undecided: decision(
          "unknown",
          "ログインの方法が決まっていません。",
          "self",
          "Google か Microsoft 365 のアカウントを使うかを決める",
        ),
      }),
    ),
    finding(
      "roster",
      "従業員の名簿",
      answer(answers.roster, {
        screen: decision("ready", "画面で登録します。"),
        csv: decision("setting", "CSV で登録します。", "self", "従業員の CSV を用意する"),
        api: decision(
          "work",
          "自社のシステムから API で登録します。",
          "system",
          "従業員の登録・変更・退職を API で送る処理を足す",
        ),
      }),
    ),
    finding(
      "data",
      "データの受け取り",
      answer(answers.data, {
        none: decision("ready", "部品の中だけで使います。"),
        csv: decision("setting", "CSV で受け取ります。", "self", "受け取る側の CSV の形を確かめる"),
        api: decision(
          "work",
          "自社のシステムへ自動で渡します。",
          "system",
          "API か変化の知らせを受け取る処理を足す",
        ),
      }),
    ),
    finding("screen", "画面の置き方", screen(answers)),
  ];
  const overall = findings.reduce<Status>(
    (current, item) => (weight[item.status] > weight[current] ? item.status : current),
    "ready",
  );
  const needsEngineer =
    answers.engineer === "none" && findings.some((item) => item.action?.who === "system");
  return { overall, findings, needsEngineer };
}
