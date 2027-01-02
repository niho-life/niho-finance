import { requirePageRole } from "@/lib/authz";
import { redirect } from "next/navigation";

export default async function PayrollHistoryPage() {
  await requirePageRole("payroll");
  redirect("/payroll#history");
}
