import { redirect } from "next/navigation";

export default async function MonthlyRedirect({ searchParams }: PageProps<"/reports/monthly">) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined) params.append(key, item);
    }
  }
  params.delete("statement");
  params.set("display", "monthly");
  redirect(`/reports/income-statement?${params}`);
}
