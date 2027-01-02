import Link from "next/link";
import { ButtonLink } from "@/components/ui/button";
import { ActionMenu } from "@/components/ui/more-menu";

/** One button: straight to the only form, or a menu of them. */
export function StartRequest({ forms }: { forms: readonly { id: string; name: string }[] }) {
  const [first] = forms;
  if (!first) return null;
  const href = (id: string) => `/me/requests/new?form=${encodeURIComponent(id)}`;
  if (forms.length === 1)
    return (
      <ButtonLink href={href(first.id)} variant="primary">
        申請を作る
      </ButtonLink>
    );
  return (
    <ActionMenu label="申請を作る" variant="primary">
      {forms.map(({ id, name }) => (
        <Link
          key={id}
          href={href(id)}
          className="flex min-h-11 items-center break-words rounded-lg px-3 text-sm font-bold hover:bg-surface-2"
        >
          {name}
        </Link>
      ))}
    </ActionMenu>
  );
}
