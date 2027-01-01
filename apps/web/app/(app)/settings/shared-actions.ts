"use server";

import { requireBooks } from "@/lib/books-guard";
import {
  createPartner,
  createWallet,
  ensureDefaultWallets,
  setPartnerActive,
  setWalletActive,
  updateInvoiceBuildingName,
  updatePartner,
  updateWallet,
  type PartnerSettings,
  type WalletUpdateInput,
  type WalletSettings,
} from "@niho-finance/db";
import { formInput, inlinePatch, parseBoolean, parseId } from "@/lib/action-result";
import type { ActionResult, RowValues } from "@/lib/action-types";
import { authorizeAction } from "@/lib/authz";

import { prisma, by, write, nothing } from "./write";
export async function saveInvoiceBuildingNameAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => updateInvoiceBuildingName(prisma(), formInput(formData), await by()),
    nothing,
  );
}

// 口座 -----------------------------------------------------------------------

export async function createWalletAction(
  formData: FormData,
): Promise<ActionResult<{ id: string; name: string; kind: WalletSettings["kind"] }>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  if (formData.get("openingBalance") || formData.get("openingBalanceDate")) await requireBooks();
  return write(
    async () => createWallet(prisma(), formInput(formData), await by()),
    ({ id, name, kind }) => ({ id, name, kind }),
  );
}

export async function ensureDefaultWalletsAction(): Promise<
  ActionResult<{ cashWalletId: string; ownerWalletId: string }>
> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => ensureDefaultWallets(prisma(), await by()),
    ({ cash, owner }) => ({ cashWalletId: cash.id, ownerWalletId: owner.id }),
  );
}

export async function updateWalletAction(id: string, formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  if (formData.get("openingBalance") || formData.get("openingBalanceDate")) await requireBooks();
  return write(
    async () =>
      updateWallet(
        prisma(),
        { ...formInput<WalletUpdateInput>(formData), id: parseId(id) },
        await by(),
      ),
    nothing,
  );
}

export async function setWalletActiveAction(id: string, isActive: boolean): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () =>
      setWalletActive(prisma(), { id: parseId(id), isActive: parseBoolean(isActive) }, await by()),
    nothing,
  );
}

// 取引先 ---------------------------------------------------------------------

const PARTNER_FIELDS = [
  "name",
  "nameKana",
  "kind",
  "invoiceRegistrationNumber",
  "defaultAccountId",
  "defaultSegmentId",
  "defaultTaxCategoryCode",
] as const;

function partnerValues(partner: PartnerSettings): RowValues {
  return {
    name: partner.name,
    nameKana: partner.nameKana ?? "",
    kind: partner.kind,
    invoiceRegistrationNumber: partner.invoiceRegistrationNumber ?? "",
    defaultAccountId: partner.defaultAccountId ?? "",
    defaultSegmentId: partner.defaultSegmentId ?? "",
    defaultTaxCategoryCode: partner.defaultTaxCategoryCode ?? "",
  };
}

export async function createPartnerAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () =>
      createPartner(
        prisma(),
        {
          ...formInput(formData),
          isIndividual:
            formData.get("isIndividual") === "individual"
              ? true
              : formData.get("isIndividual") === "corporate"
                ? false
                : null,
        },
        await by(),
      ),
    nothing,
  );
}

export async function updatePartnerAction(
  id: string,
  patch: RowValues,
): Promise<ActionResult<RowValues>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => updatePartner(prisma(), inlinePatch(id, patch, PARTNER_FIELDS), await by()),
    partnerValues,
  );
}

export async function setPartnerActiveAction(id: string, isActive: boolean): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () =>
      setPartnerActive(prisma(), { id: parseId(id), isActive: parseBoolean(isActive) }, await by()),
    nothing,
  );
}
