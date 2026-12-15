import { requirePageRole } from "@/lib/authz";
import { redirect } from "next/navigation";

export default async function PayrollHistoryPage() {
  await requirePageRole("accountant");
  redirect("/payroll#history");
}
