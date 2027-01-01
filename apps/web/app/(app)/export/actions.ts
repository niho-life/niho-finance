"use server";

import {
  cancelJournalExport,
  createJournalExport,
  getPrismaClient,
  saveExportNames,
  SettingsError,
} from "@niho-finance/db";
import { actor } from "@/lib/actor";
import { authorizeAction, payrollVisibility } from "@/lib/authz";
import { attempt, parseId } from "@/lib/action-result";

export async function exportAction(form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const db = getPrismaClient();
    const options = { actor: await actor(), ...(await payrollVisibility()) };
    const action = form.get("action");
    if (action === "cancel") {
      await cancelJournalExport(db, parseId(form.get("id")), options);
      return null;
    }
    if (action === "names") {
      const names = new Map<string, string>();
      for (const [key, value] of form) {
        if (key.startsWith("name:") && typeof value === "string")
          names.set(parseId(key.slice(5)), value);
      }
      await saveExportNames(db, Object.fromEntries(names), options);
      return null;
    }
    const format = form.get("format");
    if (format !== "freee" && format !== "yayoi") throw new SettingsError("形式を選んでください");
    const { id, count, remaining } = await createJournalExport(db, format, options);
    return { id, count, remaining };
  });
}
