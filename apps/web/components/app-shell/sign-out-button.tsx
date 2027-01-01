import { Button } from "@/components/ui/button";

export function SignOutButton({
  switchAccount = false,
  sidebar = false,
}: {
  switchAccount?: boolean;
  sidebar?: boolean;
}) {
  return (
    <form action="/sign-out" method="post">
      <Button
        type="submit"
        variant={switchAccount ? "primary" : "ghost"}
        size="sm"
        className={
          sidebar
            ? "md:max-lg:w-full md:max-lg:whitespace-normal md:max-lg:px-1 md:max-lg:text-[11px]"
            : undefined
        }
      >
        {switchAccount ? "別のアカウントでログイン" : "ログアウト"}
      </Button>
    </form>
  );
}
