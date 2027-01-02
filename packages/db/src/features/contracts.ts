// Requires features: contracts
import { countContractReviews, contractReviews } from "../contracts";
import { eligibleUser } from "../users";
import { todayInJapan } from "../dates";
import type { Feature } from "./types";

export const contracts: Feature = {
  keys: ["contracts"],
  async openWork(db) {
    return { contracts: await countContractReviews(db, todayInJapan()) };
  },
  async *actions(db, today, options) {
    const id = options.expenseApprovalActorId;
    if (
      !id ||
      !(await db.company
        .findFirst({ orderBy: { createdAt: "asc" }, select: { contractsEnabled: true } })
        .then((company) => company?.contractsEnabled))
    )
      return;
    if (
      !(await db.user.findFirst({
        where: { id, ...eligibleUser(), AND: [{ role: { in: ["owner", "accountant"] } }] },
        select: { id: true },
      }))
    )
      return;
    yield (await contractReviews(db, today)).map((row) => ({
      key: "contract:" + row.id,
      category: "deadline" as const,
      kind: "deadline" as const,
      title: row.title,
      partner: row.counterparty,
      status: "確認待ち",
      label: "契約を確認",
      href: "/contracts/" + row.id + "?from=actions",
      date: row.deadline,
      dueDate: row.deadline,
    }));
  },
};
