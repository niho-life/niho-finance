/** What a person does with a timestamp from the evidence screen (13-documents §4.3). */
import {
  getDocumentTimestamp,
  recordTimestampCheck,
  SettingsError,
  type PrismaClient,
} from "@niho-finance/db";
import { getDocumentStorage } from "@niho-finance/storage";
import { sha256Hex } from "@niho-finance/storage/save";
import type { DocumentStorage } from "@niho-finance/storage/types";
import type { TimestampConfig } from "./config";
import { requestTimestamp, type TimestampSending } from "./request";
import { verifyTimestampCertificate } from "./verify";

/** 「もう一度依頼する」: one more from the month's allowance. */
export async function requestTimestampAgain(
  prisma: PrismaClient,
  documentId: string,
  config: TimestampConfig | null,
  options: Omit<TimestampSending, "config">,
): Promise<void> {
  if (!config) throw new SettingsError("タイムスタンプの設定がオフです");
  const outcome = await requestTimestamp(prisma, documentId, { ...options, config, again: true });
  if (outcome === "sent") return;
  if (outcome === "quota") {
    throw new SettingsError("今月の枠を使い切っています。枠が戻ってから依頼してください");
  }
  if (outcome === "busy" || outcome === "not_target") {
    throw new SettingsError("いまは依頼できません。画面を読み込み直してください");
  }
  throw new SettingsError("依頼を送れませんでした。メールの設定を確かめてください");
}

/** 「もう一度確認する」: verifies the kept certificate again and keeps the answer. */
export async function recheckTimestamp(
  prisma: PrismaClient,
  documentId: string,
  {
    actor,
    storage = getDocumentStorage(),
    now = new Date(),
  }: { actor: string; storage?: DocumentStorage; now?: Date },
): Promise<void> {
  const [view, document] = await Promise.all([
    getDocumentTimestamp(prisma, documentId, null),
    prisma.document.findUnique({ where: { id: documentId }, select: { sha256: true } }),
  ]);
  if (!view?.certificate || !document) throw new SettingsError("確認できる証明書がありません");
  const pdf = await storage.read(view.certificate.key);
  const result =
    sha256Hex(pdf) === view.certificate.sha256
      ? await verifyTimestampCertificate(pdf, document.sha256)
      : { verified: false as const, problem: "保存した証明書のファイルが変わっています" };
  await recordTimestampCheck(prisma, view.certificate.id, result, { actor, now });
}
