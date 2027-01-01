import { notFound } from "next/navigation";
import { features } from "@/features";
export const metadata = { title: "待機中の経費" };

export default function WaitingExpenses(props: PageProps<"/expenses/waiting">) {
  const Page = features.find((feature) => feature.WaitingExpenses)?.WaitingExpenses;
  if (!Page) notFound();
  return <Page {...props} />;
}
