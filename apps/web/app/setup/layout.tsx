import type { Metadata } from "next";
import { loadBranding } from "@/lib/branding";
import type { ReactNode } from "react";
import { BrandMark } from "@/components/app-shell/brand-mark";

export const metadata: Metadata = { title: "初期設定" };

/** The wizard lives outside the app frame: a light page with the progress only (10 §3). */
export default async function SetupLayout({ children }: { children: ReactNode }) {
  const { name, logo } = await loadBranding();
  return (
    <div className="min-h-dvh px-4 pt-6 pb-16 md:px-8 md:pt-10">
      <div className="mx-auto flex w-full max-w-[760px] flex-col gap-6">
        <div className="flex items-center gap-2.5 font-extrabold">
          <BrandMark logo={logo} />
          {name}
          <span className="text-[13px] font-semibold text-muted">初期設定</span>
        </div>
        {children}
      </div>
    </div>
  );
}
