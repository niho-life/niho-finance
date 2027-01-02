import { loadHandover } from "@niho-finance/db";
import type { Metadata } from "next";
import { PageHeader } from "@/components/ui/page-header";
import { currentUser, payrollVisibility } from "@/lib/authz";
import { db } from "@/lib/data";
import { HandoverList } from "./handover-list";
import { handoverRows } from "./rows";

export const metadata: Metadata = { title: "ほかの会計ソフトからの引き継ぎ" };

/** 設定 › ほかの会計ソフトからの引き継ぎ (10 §3.2): the one place every hand-over starts from. */
export default async function HandoverPage() {
  const prisma = await db();
  const { payrollDetail } = await payrollVisibility();
  const [handover, user] = await Promise.all([
    loadHandover(prisma, { payroll: payrollDetail }),
    currentUser(),
  ]);
  const canManage = user.state !== "unregistered" && user.role === "owner";
  return (
    <>
      <PageHeader
        title="ほかの会計ソフトからの引き継ぎ"
        back={{ href: "/settings", label: "設定" }}
      />
      {handover ? (
        <HandoverList rows={handoverRows(handover, canManage)} />
      ) : (
        <p>初期設定から会計期間を作ってください</p>
      )}
    </>
  );
}
