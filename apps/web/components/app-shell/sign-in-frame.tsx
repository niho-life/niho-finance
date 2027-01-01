import type { loadBranding } from "@/lib/branding";
import type { ReactNode } from "react";
import { BrandMark } from "./brand-mark";

export function SignInFrame({
  title,
  children,
  branding: { name, logo },
}: {
  title: string;
  children: ReactNode;
  branding: Awaited<ReturnType<typeof loadBranding>>;
}) {
  return (
    <main className="min-h-dvh px-4 pt-10 pb-16 md:px-8">
      <div className="mx-auto flex w-full max-w-[560px] flex-col gap-5">
        <div className="flex items-center gap-2.5 font-extrabold">
          <BrandMark logo={logo} />
          {name}
        </div>
        <div className="flex flex-col gap-3 rounded-card border border-border bg-surface px-5 py-6">
          <h1 className="text-[20px] font-extrabold leading-tight">{title}</h1>
          {children}
        </div>
      </div>
    </main>
  );
}
