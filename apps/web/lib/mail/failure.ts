import { blockedMailHost, type MailFailure } from "@niho-finance/db";

export function mailFailureText(category: MailFailure, kind: string) {
  return {
    blocked: blockedMailHost,
    connection: "サーバーにつながりません。サーバーの名前とポートを確認してください",
    certificate: "サーバーの証明書を確認できません。サーバーの名前を確認してください",
    tls: "サーバーが暗号化した送信に対応していません。別のサーバーかポートを使ってください",
    auth:
      kind === "google"
        ? "利用者名かアプリ パスワードが違います"
        : "利用者名かパスワードが違います",
    limit: "メールサーバーの送信の上限に達しました。時間をおいて試してください",
    sender: "差出人のアドレスが断られました。メールの側に、別名として登録してください",
    other: "メールサーバーが受け付けませんでした",
  }[category];
}

export function classifyMailFailure(error: unknown): MailFailure {
  const { category, code, originalCode, command, responseCode, response, message } = (error ??
    {}) as {
    category?: MailFailure;
    code?: string;
    originalCode?: string;
    command?: string;
    responseCode?: number;
    response?: string;
    message?: string;
  };
  if (category) return category;
  if (code === "BLOCKED") return "blocked";
  if (
    responseCode === 454 ||
    responseCode === 421 ||
    /\b(?:5\.4\.5|4\.7\.0)\b/.test(response ?? "")
  )
    return "limit";
  if (command === "MAIL FROM" && responseCode && responseCode >= 400) return "sender";
  if (code === "EAUTH" && responseCode && responseCode >= 500 && responseCode < 600) return "auth";
  if (
    /CERT_|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|certificate|self.signed/i.test(
      [code, originalCode, message].join(" "),
    )
  )
    return "certificate";
  if (code === "ETLS" || command === "STARTTLS") return "tls";
  if (
    [
      "EDNS",
      "ECONNECTION",
      "ESOCKET",
      "ETIMEDOUT",
      "ECONNREFUSED",
      "ECONNRESET",
      "ENOTFOUND",
      "EAI_AGAIN",
    ].includes(code ?? "")
  )
    return "connection";
  return "other";
}
