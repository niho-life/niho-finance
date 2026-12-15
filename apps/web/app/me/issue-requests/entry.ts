import { getDocumentApprovalTypes } from "@niho-finance/db";
import { db } from "@/lib/data";

export async function hasIssueRequestEntry(userId: string): Promise<boolean> {
  const prisma = await db();
  if ((await getDocumentApprovalTypes(prisma)).length > 0) return true;
  return Boolean(
    await prisma.documentIssueApproval.findFirst({
      where: { OR: [{ requestedById: userId }, { approverId: userId }] },
      select: { id: true },
    }),
  );
}
