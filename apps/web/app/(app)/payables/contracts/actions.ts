"use server";

import {
  cancelServiceContract,
  attachServiceContractDocument,
  createServiceContract,
  decideServiceRenewal,
  getPrismaClient,
  SettingsError,
  recordContractNotice,
  recordServiceReceipt,
  setPartnerSpecifiedContractor,
  updateServiceConditions,
  type ContractNoticeInput,
  type ContractReceiptInput,
  type ServiceContractInput,
  type ServiceRenewalInput,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { attempt, formValues, parseId } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export type ContractOperation =
  | "create"
  | "attach"
  | "conditions"
  | "renewal"
  | "disclosure"
  | "notice"
  | "exempt"
  | "receipt"
  | "cancel"
  | "subject";

export async function writeContract(
  operation: ContractOperation,
  id: string,
  form: FormData,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const prisma = getPrismaClient();
  const by = await actor();
  const fields = formValues(form);
  const conditions = {
    work: fields.work ?? "",
    rate: fields.rate,
    receiptDay: fields.receiptDay,
    receiptPlace: fields.receiptPlace ?? "",
    inspectionRequired: fields.inspectionRequired === "on",
    inspectionCondition: fields.inspectionCondition ?? "",
    closingDay: fields.closingDay,
    dueMonths: fields.dueMonths,
    dueDay: fields.dueDay,
    feeKind: fields.feeKind as ServiceContractInput["feeKind"],
  };
  const result = await attempt(async () => {
    if (fields.needsDocument) throw new SettingsError("契約書を預けてください");
    if (operation === "create") {
      return createServiceContract(
        prisma,
        {
          ...conditions,
          partnerId: fields.partnerId,
          isIndividual: fields.isIndividual ? fields.isIndividual === "individual" : undefined,
          contractDocumentId: fields.contractDocumentId,
          startsOn: fields.startsOn,
          endsOn: fields.endsOn,
          renewedFromId: fields.renewedFromId,
          compensationKind: fields.compensationKind as ServiceContractInput["compensationKind"],
        },
        by,
      );
    }
    const key = parseId(id);
    switch (operation) {
      case "attach":
        return attachServiceContractDocument(prisma, key, fields.contractDocumentId ?? "", by);
      case "conditions":
        return updateServiceConditions(prisma, key, conditions, by);
      case "renewal":
        return decideServiceRenewal(prisma, key, fields as ServiceRenewalInput, by);
      case "disclosure":
      case "notice":
      case "exempt":
        return recordContractNotice(
          prisma,
          key,
          { ...(fields as ContractNoticeInput), kind: operation },
          by,
        );
      case "receipt":
        return recordServiceReceipt(
          prisma,
          key,
          {
            ...(fields as ContractReceiptInput),
            minutes: fields.minutes || undefined,
          },
          { actor: by },
        );
      case "cancel":
        return cancelServiceContract(prisma, key, fields.reason ?? "", by);
      case "subject":
        return setPartnerSpecifiedContractor(
          prisma,
          key,
          fields.subject === "yes" ? true : fields.subject === "no" ? false : null,
          by,
        );
    }
  });
  if (!result.ok) return result;
  revalidatePath("/", "layout");
  if (operation === "create" && result.data) redirect(`/payables/contracts/${result.data}`);
  if (operation === "cancel") redirect("/payables/contracts");
  return { ok: true, data: null };
}
