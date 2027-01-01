import { Button } from "@/components/ui/button";
import { NavIcon } from "./icons";

export const sidebarRow =
  "relative flex min-h-11 flex-col items-center justify-center gap-1 rounded-[10px] px-0.5 py-1 text-[10px] leading-tight whitespace-nowrap lg:min-h-9 lg:flex-row lg:justify-start lg:gap-2.5 lg:px-2.5 lg:py-0 lg:text-[14px]";
export const moreRow =
  "flex min-h-12 items-center gap-3 border-b border-border px-1 py-3 hover:bg-black/[0.02]";

export function SignOutButton({
  switchAccount = false,
  placement,
}: {
  switchAccount?: boolean;
  placement?: "sidebar" | "more" | "tab";
}) {
  if (placement) {
    const style = {
      sidebar: sidebarRow + " font-medium text-muted hover:bg-black/[0.04] hover:text-text",
      more: moreRow + " font-bold whitespace-nowrap",
      tab: "flex min-h-12 flex-col items-center justify-center gap-0.5 text-[10px] font-medium text-muted",
    };
    return (
      <form action="/sign-out" method="post">
        <button type="submit" className={style[placement] + " w-full cursor-pointer"}>
          {placement !== "more" ? (
            <NavIcon
              name="signOut"
              className={placement === "tab" ? "my-[3px] size-[22px]" : "size-5 lg:size-[18px]"}
            />
          ) : null}
          ログアウト
        </button>
      </form>
    );
  }
  return (
    <form action="/sign-out" method="post">
      <Button type="submit" variant={switchAccount ? "primary" : "ghost"} size="sm">
        {switchAccount ? "別のアカウントでログイン" : "ログアウト"}
      </Button>
    </form>
  );
}
