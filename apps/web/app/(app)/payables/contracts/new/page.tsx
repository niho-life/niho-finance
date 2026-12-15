import { getServiceContract, todayInJapan } from "@niho-finance/db";
import { addDays } from "@niho-finance/ledger";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { authorize } from "@/lib/authz";
import { db } from "@/lib/data";
import { contractEvidence } from "../evidence";
import { NewContractForm } from "../form";

export const metadata = { title: "業務委託の契約登録" };

export default async function NewContractPage({
  searchParams,
}: PageProps<"/payables/contracts/new">) {
  await authorize("accountant", { registerFirstOwner: false });
  const { renew } = await searchParams;
  const prisma = await db();
  const [partners, documents, previous] = await Promise.all([
    prisma.partner.findMany({
      where: { isActive: true, mergedIntoId: null },
      select: {
        id: true,
        name: true,
        paymentClosingDay: true,
        paymentDueMonths: true,
        paymentDueDay: true,
        withholdingKind: true,
      },
      orderBy: { name: "asc" },
    }),
    contractEvidence(prisma),
    typeof renew === "string" ? getServiceContract(prisma, renew) : null,
  ]);
  const renewal =
    previous && !previous.cancelledAt
      ? {
          id: previous.id,
          partnerId: previous.partnerId,
          beginsOn: addDays(previous.effectiveEnd, 1),
          terms: {
            work: previous.work,
            rate: String(previous.rate),
            receiptDay: previous.receiptDay,
            receiptPlace: previous.receiptPlace,
            inspectionRequired: previous.inspectionRequired,
            inspectionCondition: previous.inspectionCondition,
            closingDay: previous.closingDay,
            dueMonths: previous.dueMonths,
            dueDay: previous.dueDay,
            feeKind: previous.feeKind,
          },
        }
      : undefined;
  return (
    <>
      <PageHeader
        title={renewal ? "契約の更新" : "業務委託の契約登録"}
        back={{ href: "/payables/contracts", label: "業務委託の契約" }}
      />
      {documents.length ? (
        <NewContractForm
          today={todayInJapan()}
          partners={partners.map((partner) => ({
            id: partner.id,
            label: partner.name,
            closingDay: partner.paymentClosingDay ?? 31,
            dueMonths: partner.paymentDueMonths ?? 1,
            dueDay: partner.paymentDueDay ?? 31,
            withholdingKind: partner.withholdingKind,
          }))}
          documents={documents}
          renewal={renewal}
        />
      ) : (
        <ButtonLink href="/documents" variant="secondary">
          契約書の証憑を追加する
        </ButtonLink>
      )}
    </>
  );
}
