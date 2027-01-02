import { features } from "@/features";
import { redirect } from "next/navigation";
export const metadata = { title: "検索" };
export default function SearchPage(props: PageProps<"/search">) {
  const Search = features.find((feature) => feature.search)?.search;
  if (!Search) redirect("/");
  return <Search {...props} />;
}
