import type { Db } from "./audit";
export async function isDocumentDiscarded(db: Db, documentId: string): Promise<boolean> {
  return (await db.document.count({ where: { id: documentId, discardedAt: { not: null } } })) > 0;
}

// ---------------------------------------------------------------------------
// 登録した後の取り消し
// ---------------------------------------------------------------------------
