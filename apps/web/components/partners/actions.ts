"use server";

import { createPartner, getPrismaClient } from "@niho-finance/db";
import { z } from "zod";
import { attempt } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

const inlinePartnerSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: "取引先名を入力してください" })
    .max(200, { error: "取引先名は 200 文字以内にしてください" }),
});

export async function createPickerPartnerAction(name: string, kind: "customer" | "vendor") {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const parsed = inlinePartnerSchema.parse({ name });
    const partner = await createPartner(
      getPrismaClient(),
      { name: parsed.name, kind: z.enum(["customer", "vendor"]).parse(kind) },
      { actor: await actor() },
    );
    return {
      id: partner.id,
      name: partner.name,
      kind: partner.kind,
      address: null,
      email: null,
      defaultAccountId: null,
      defaultSegmentId: null,
      isActive: partner.isActive,
    };
  });
}
