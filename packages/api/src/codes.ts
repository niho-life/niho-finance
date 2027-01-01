/** 科目 and セグメント are received by code (27-platform §4); the functions of packages/db take IDs. */
import { SettingsError, type Db } from "@niho-finance/db";

type Code = string | null | undefined;

/** `null` and a missing code stay as they are. */
export async function accountIdOf(db: Db, code: Code, field: string): Promise<Code> {
  if (code === null || code === undefined) return code;
  const row = await db.account.findUnique({ where: { code }, select: { id: true } });
  if (!row) throw new SettingsError(`科目のコード「${code}」が見つかりません`, { field });
  return row.id;
}

export async function segmentIdOf(db: Db, code: Code, field: string): Promise<Code> {
  if (code === null || code === undefined) return code;
  const row = await db.segment.findUnique({ where: { code }, select: { id: true } });
  if (!row) throw new SettingsError(`セグメントのコード「${code}」が見つかりません`, { field });
  return row.id;
}
