import { PageHeader } from "@/components/ui/page-header";
import { notFound, redirect } from "next/navigation";
import { currentUser, requirePageRole } from "@/lib/authz";
import { declaration } from "@/lib/own/declaration";
import { publicUser, ownNav } from "@/lib/own/access";
import { SelfServiceNav } from "@/app/me/nav";
import { OwnPage } from "@/lib/own/boundary";
import { CompanyShell } from "@/components/app-shell/company-shell";
import { requireSetupReady } from "@/lib/shell";
export default async function CompanyPage({ params, searchParams }: PageProps<"/own/[...path]">) {
  const user = await currentUser();
  if (user.state === "unregistered" || user.payrollOnly) redirect("/forbidden?reason=unregistered");
  const { path } = await params;
  const requested = "/" + path.join("/");
  const page = declaration.pages
    .filter((p) => requested === p.path || requested.startsWith(p.path + "/"))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (!page) notFound();
  await requirePageRole(page.access ?? "owner");
  const identity = publicUser(user);
  if (!identity) redirect("/forbidden?reason=unregistered");
  const body = (
    <>
      <PageHeader title={page.title} />
      <OwnPage
        name={page.path}
        props={{
          path: path.slice(page.path.split("/").length - 1),
          search: await searchParams,
          user: identity,
        }}
      />
    </>
  );
  if (user.role === "employee")
    return (
      <main className="mx-auto max-w-3xl p-4">
        <SelfServiceNav
          inline
          items={[
            { href: "/me", label: "本人の画面", enabled: true },
            ...ownNav(user).map((item) => ({ ...item, enabled: true })),
          ]}
        />
        {body}
      </main>
    );
  await requireSetupReady();
  return <CompanyShell user={user}>{body}</CompanyShell>;
}
