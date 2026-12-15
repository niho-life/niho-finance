"use server";

import {
  getPrismaClient,
  previewOfficerRevision,
  saveOfficerRevision,
  saveOfficerTerms,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { attemptPayroll } from "../../../_lib/errors";

export async function previewOfficerRevisionAction(values: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attemptPayroll(() => previewOfficerRevision(getPrismaClient(), values));
}

export async function saveOfficerRevisionAction(values: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const by = await actor();
  const result = await attemptPayroll(() =>
    saveOfficerRevision(getPrismaClient(), values, { actor: by }),
  );
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

export async function saveOfficerTermsAction(values: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const by = await actor();
  const result = await attemptPayroll(() =>
    saveOfficerTerms(getPrismaClient(), values, { actor: by }),
  );
  if (result.ok) revalidatePath("/", "layout");
  return result;
}
