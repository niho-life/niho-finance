import { payrollVisibility } from "@/lib/authz";
import type { Metadata } from "next";
import {
  applyOutgoingMatch,
  getWalletTransaction,
  loadOutgoingMatches,
  todayInJapan,
} from "@niho-finance/db";
import { SettingsError } from "@niho-finance/db";
import { LedgerValidationError } from "@niho-finance/ledger";
import { redirect } from "next/navigation";
import { requirePageRole, authorize } from "@/lib/authz";
import { db } from "@/lib/data";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { revalidatePath } from "next/cache";

export const metadata: Metadata = { title: "出金明細を支払に充てる" };

export default async function MatchOutgoingPage({ searchParams }: PageProps<"/payables/match">) {
  await requirePageRole("accountant");

  const params = await searchParams;
  const statement = typeof params.statement === "string" ? params.statement : "";
  if (!statement) redirect("/actions");
  const choices = (
    await loadOutgoingMatches(await db(), todayInJapan(), await payrollVisibility())
  ).get(statement);
  if (!choices && !params.error) redirect("/actions");
  const line = await getWalletTransaction(await db(), statement);
  async function apply(formData: FormData) {
    "use server";
    const actor = await authorize("accountant");
    const rawKind = formData.get("kind");
    if (rawKind === "payroll" || rawKind === "payroll_tax") await authorize("payroll");
    const rawId = formData.get("id");
    const kind = typeof rawKind === "string" ? rawKind : "";
    const id = typeof rawId === "string" ? rawId : "";
    const rawSourceKind = formData.get("sourceKind");
    const sourceKind =
      rawSourceKind === "monthly" || rawSourceKind === "bonus" || rawSourceKind === "year_end"
        ? rawSourceKind
        : undefined;
    const employeeIds = formData
      .getAll("employeeId")
      .filter((value): value is string => typeof value === "string");
    try {
      await applyOutgoingMatch(
        await db(),
        statement,
        {
          kind,
          id,
          ...(sourceKind ? { sourceKind } : {}),
          ...(employeeIds.length ? { employeeIds } : {}),
        },
        { actor, ...(await payrollVisibility()) },
      );
    } catch (error) {
      if (!(error instanceof SettingsError || error instanceof LedgerValidationError)) throw error;
      redirect(
        `/payables/match?statement=${encodeURIComponent(statement)}&error=${encodeURIComponent(error.message)}`,
      );
    }
    revalidatePath("/actions");
    revalidatePath("/statements");
    revalidatePath("/expenses");
    revalidatePath("/payables");
    revalidatePath("/payroll");
    revalidatePath("/closing");
    redirect("/actions");
  }
  return (
    <>
      <PageHeader title="出金明細を支払に充てる" back={{ href: "/actions", label: "要対応" }} />
      {line && (
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 border-b border-border pb-3">
          <p className="min-w-0 break-words">
            {formatDate(line.txnDate)} · {line.walletName} · {line.descriptionRaw}
          </p>
          <p className="num font-bold">{formatYenDisplay(line.amount)} 円</p>
        </div>
      )}
      {typeof params.error === "string" && (
        <p role="alert" className="text-danger">
          {params.error}
        </p>
      )}
      {!choices?.length ? (
        <p>一致する支払予定はありません</p>
      ) : (
        <ul className="divide-y divide-border">
          {choices.map((item) => (
            <li
              key={`${item.kind}:${item.id}:${item.sourceKind ?? ""}:${(item.employeeIds ?? []).join(":")}`}
              className="flex flex-wrap items-center justify-between gap-3 py-3"
            >
              <div className={`min-w-0 break-words ${item.parts ? "flex-1 basis-80" : ""}`}>
                <p className="font-bold">
                  {item.parts ? `支払 ${item.parts.length} 件` : item.name}
                </p>
                <p className="text-sm text-muted">
                  {formatYenDisplay(item.amount)} 円 ·{" "}
                  {item.kind === "group"
                    ? "総合振込"
                    : item.kind === "payable"
                      ? "受領請求書"
                      : item.kind === "trade"
                        ? "手入力の未払"
                        : item.kind === "expense"
                          ? "立替精算"
                          : item.kind === "payroll_tax"
                            ? "給与の納付予定"
                            : "給与・賞与"}
                </p>
                {item.parts && (
                  <ul className="mt-2 max-w-xl text-sm">
                    {item.parts.map((part) => (
                      <li className="flex justify-between gap-3 py-1" key={part.ref}>
                        <span className="min-w-0 break-words">{part.label}</span>
                        <span className="num shrink-0">
                          {formatYenDisplay(BigInt(part.amount))} 円
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {item.restricted ? (
                <p>給与を扱う人が照合します</p>
              ) : (
                <form action={apply}>
                  <input type="hidden" name="kind" value={item.kind} />
                  <input type="hidden" name="id" value={item.id} />
                  {item.sourceKind ? (
                    <input type="hidden" name="sourceKind" value={item.sourceKind} />
                  ) : null}
                  {item.employeeIds?.map((employeeId) => (
                    <input key={employeeId} type="hidden" name="employeeId" value={employeeId} />
                  ))}
                  <Button
                    type="submit"
                    size="sm"
                    variant={choices.length === 1 ? "primary" : undefined}
                    className="max-md:min-h-11"
                  >
                    {item.kind === "group"
                      ? `${item.parts?.length ?? 0} 件の支払を登録`
                      : item.kind === "payroll_tax"
                        ? "納付に充てる"
                        : item.kind === "payroll"
                          ? "給与の振込に充てる"
                          : "この支払に充てる"}
                  </Button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
