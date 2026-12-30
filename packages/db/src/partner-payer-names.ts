import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { SettingsError } from "./errors";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

const small = "ァィゥェォッャュョヮヵヶ";
const large = "アイウエオツヤユヨワカケ";
const forms =
  "株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|社団法人|財団法人|医療法人|学校法人|カブシキガイシヤ|ユウゲンガイシヤ|ゴウドウガイシヤ|イリヨウホウジン|シヤダンホウジン|ザイダンホウジン|ガツコウホウジン";
const short = "カ|ユ|ド|イ|シヤ|ザイ|ガク|株|有|同|医|社|財|学";
const prefix = new RegExp(`^(?:${forms}|\\(?(?:${short})\\)|\\((?:${short}))`, "u");
const suffix = new RegExp(`(?:${forms}|\\((?:${short})\\)?|(?:${short})\\))$`, "u");

export function normalizePayerName(name: string) {
  let key = name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ぁ-ゖ]/gu, (char) => String.fromCharCode(char.charCodeAt(0) + 0x60))
    .replace(/[ァィゥェォッャュョヮヵヶ]/gu, (char) => large[small.indexOf(char)]!)
    .replace(/[^\p{L}\p{N}()]+|ー/gu, "");
  let previous;
  do {
    previous = key;
    key = key.replace(prefix, "").replace(suffix, "");
  } while (previous !== key);
  key = key.replace(/[()]/gu, "");
  return [...key].length > 1 ? key : "";
}

function validLengthAndDigits(name: string) {
  const value = name.normalize("NFKC");
  return [...value].length <= 48 && !/\p{Nd}{4}/u.test(value);
}

export function statementPayerText(line: { counterparty: string | null; description: string }) {
  if (line.counterparty?.trim()) return line.counterparty;
  return (
    line.description.match(/^\s*(?:振込入金|振込|入金|[フﾌ][リﾘ][コｺ][ミﾐ])[：:\s]+(.+)$/u)?.[1] ??
    null
  );
}

export function statementPayerName(line: { counterparty: string | null; description: string }) {
  const name = statementPayerText(line);
  if (!name || !validLengthAndDigits(name)) return null;
  if (line.counterparty?.trim()) return name;
  return /^(?:[ァ-ヺー・A-Z0-9 ()./,「」&-]|\u3099|\u309A)+$/u.test(name.normalize("NFKC"))
    ? name
    : null;
}

export async function payerDirectory(db: Db) {
  const partners = await db.partner.findMany({
    select: {
      id: true,
      name: true,
      nameKana: true,
      mergedIntoId: true,
      isActive: true,
      payerNames: { select: { name: true } },
    },
  });
  const byId = new Map(partners.map((row) => [row.id, row]));
  return new Map(
    partners.map((row) => {
      const master = byId.get(row.mergedIntoId ?? row.id) ?? row;
      const names = new Set([
        row.name,
        row.nameKana,
        master.name,
        master.nameKana,
        ...(master.isActive ? master.payerNames.map((item) => item.name) : []),
      ]);
      return [
        row.id,
        { id: master.id, names: [...names].filter((name): name is string => !!name) },
      ];
    }),
  );
}

export async function rememberPayerName(
  tx: Tx,
  partnerId: string,
  name: string | null,
  actor: string,
  manual = false,
) {
  if (name && !validLengthAndDigits(name)) {
    if (manual)
      throw new SettingsError("振込名義は 48 文字以内で、4 桁以上続く数字を除いて入力してください");
    return null;
  }
  const key = normalizePayerName(name ?? "");
  if (!name || !key) {
    if (manual) throw new SettingsError("振込名義を 2 文字以上で入力してください");
    return null;
  }
  await lockSettings(tx, "partners");
  const partner = await tx.partner.findUnique({
    where: { id: partnerId },
    include: { mergedInto: true },
  });
  const master = partner?.mergedInto ?? partner;
  if (!master || !master.isActive || (manual && master.id !== partnerId)) {
    if (manual) throw new SettingsError("有効な取引先を選んでください");
    return null;
  }
  if (
    [master.name, master.nameKana, partner?.name, partner?.nameKana].some(
      (value) => value && normalizePayerName(value) === key,
    )
  ) {
    if (manual) throw new SettingsError("取引先の名前・カナと一致しています");
    return null;
  }
  const where = { partnerId_matchKey: { partnerId: master.id, matchKey: key } };
  const before = await tx.partnerPayerName.findUnique({ where });
  if (manual && before) throw new SettingsError("この振込名義は登録済みです");
  const after = await tx.partnerPayerName.upsert({
    where,
    create: { ...where.partnerId_matchKey, name },
    update: { lastUsedAt: new Date(), name },
  });
  await appendAuditLog(tx, {
    entity: "partner",
    entityId: master.id,
    actor,
    action: before ? "partner.payer_name_use" : "partner.payer_name_add",
    before,
    after,
  });
  return before ? null : name;
}

export async function addPartnerPayerName(db: Db, partnerId: string, name: string, actor: string) {
  const value = z.string().max(200).parse(name);
  return runInTransaction(db, (tx) => rememberPayerName(tx, partnerId, value, actor, true));
}

export async function removePartnerPayerName(
  db: Db,
  partnerId: string,
  key: string,
  actor: string,
) {
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "partners");
    const where = { partnerId_matchKey: { partnerId, matchKey: key } };
    const before = await tx.partnerPayerName.findUnique({ where });
    if (!before) throw new SettingsError("振込名義が変わりました。画面を読み込み直してください");
    await tx.partnerPayerName.delete({ where });
    await appendAuditLog(tx, {
      actor,
      entity: "partner",
      entityId: partnerId,
      action: "partner.payer_name_remove",
      before,
    });
  });
}

export async function mergePayerNames(tx: Tx, sourceId: string, targetId: string) {
  const names = await tx.partnerPayerName.findMany({ where: { partnerId: sourceId } });
  for (const row of names) {
    const where = { partnerId_matchKey: { partnerId: targetId, matchKey: row.matchKey } };
    const current = await tx.partnerPayerName.findUnique({ where });
    if (!current || row.lastUsedAt > current.lastUsedAt) {
      const data = { name: row.name, lastUsedAt: row.lastUsedAt };
      await tx.partnerPayerName.upsert({
        where,
        create: { ...where.partnerId_matchKey, ...data },
        update: data,
      });
    }
  }
  await tx.partnerPayerName.deleteMany({ where: { partnerId: sourceId } });
  return names;
}
