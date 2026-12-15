import { redirect } from "next/navigation";
import { selfServiceIdentity } from "@/lib/authz";

export const metadata = { title: "支払依頼" };

export default async function NewPaymentRequestPage() {
  const user = await selfServiceIdentity();
  if (user.role !== "employee") redirect("/me/expenses");
  redirect("/me/expenses?request=new");
}
