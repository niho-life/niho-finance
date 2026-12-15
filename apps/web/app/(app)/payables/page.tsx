import type { Metadata } from "next";
import { redirect } from "next/navigation";

export const metadata: Metadata = { title: "支払" };

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Old payables URLs continue at the matching queue in the unified expenses screen. */
export default async function PayablesPage({ searchParams }: PageProps<"/payables">) {
  const params = await searchParams;
  const status = text(params.status);
  const queue = status === "paid" ? "recorded" : status === "all" ? "all" : "due";
  const query = new URLSearchParams({ queue });
  for (const key of ["q", "partner", "page", "registered", "method", "period", "payments"]) {
    const value = text(params[key]);
    if (value) query.set(key, value);
  }
  redirect(`/expenses?${query}`);
}
