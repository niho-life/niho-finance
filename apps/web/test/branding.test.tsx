import type { ComponentProps } from "react";
import type * as NextServer from "next/server";
import type * as Branding from "@/lib/branding";
import type * as Db from "@niho-finance/db";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { brandingInput, brandColors, DEFAULT_BRAND_NAME, logoHash } from "@niho-finance/db";
import { normalizeBrandLogo } from "@/lib/brand-logo";
import { renderPolicyBlocks } from "@/lib/documents/policy";
import { generateMetadata } from "@/app/layout";
import SetupLayout from "@/app/setup/layout";
import SelfServiceLayout, { generateMetadata as selfMetadata } from "@/app/me/layout";
import { SelfServiceShell } from "@/app/me/shell";
import { SignInFrame } from "@/components/app-shell/sign-in-frame";
import { Brand, AppShell } from "@/components/app-shell/app-shell";
import { GET } from "@/app/branding/logo/route";

const branding = vi.hoisted(() => ({
  name: "架空の勤怠",
  color: "#124080",
  logo: "/branding/logo?v=test",
}));
const company = vi.hoisted(() => ({ findFirst: vi.fn() }));
vi.mock("@/lib/data", () => ({ db: () => ({ company }) }));
vi.mock("@/lib/branding", async (original) => ({
  ...(await original<typeof Branding>()),
  loadBranding: () => branding,
}));
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof Db>()),
  getPrismaClient: () => ({ company }),
}));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof NextServer>()),
  connection: async () => {},
}));
vi.mock("@/lib/authz", () => ({
  selfServiceIdentity: () => Promise.resolve({ role: "employee", employeeId: "one" }),
}));
vi.mock("@/lib/self-service", () => ({ loadSelfServiceAccess: () => ({}) }));
vi.mock("@/app/me/nav", () => ({ SelfServiceNav: () => null }));
vi.mock("@/components/app-shell/company-shell", () => ({ CompanyShell: () => null }));
vi.mock("@/features", () => ({ features: [] }));
vi.mock("@/components/app-shell/side-nav", () => ({ SideNav: () => null }));
vi.mock("@/components/app-shell/bottom-tabs", () => ({ BottomTabs: () => null }));

describe("表示", () => {
  it("既定の色は CSS をそのまま使い、薄すぎる色や不正な文字列は拒む", () => {
    for (const value of [null, "#4b9e5e", "#ffffff", "#ff0", "red", "#123456;background:red"])
      expect(brandColors(value)).toBeUndefined();
    expect(brandColors("#000000")).toEqual({
      "--primary": "#000000",
      "--primary-ink": "#000000",
      "--primary-soft": "#e0e0e0",
    });
    expect(brandColors("#ff0000")?.["--primary-ink"]).not.toBe("#ff0000");
  });
  it("保存時は白との比率と表示名を検査する", () => {
    const values = { brandColor: "#124080", brandName: "名".repeat(30) };
    expect(brandingInput.safeParse(values).success).toBe(true);
    for (const brandColor of ["#ffffff", "#aaaaaa", "#fff", "rgb(0,0,0)"])
      expect(brandingInput.safeParse({ ...values, brandColor }).success).toBe(false);
    for (const brandName of ["名".repeat(31), "社\n名"])
      expect(brandingInput.safeParse({ ...values, brandName }).success).toBe(false);
  });
  it("画面とタブ、規程に同じ表示名を使う", async () => {
    for (const view of [
      SignInFrame({ branding, title: "ログイン", children: null }),
      await SetupLayout({ children: null }),
      await SelfServiceShell(
        (await SelfServiceLayout({ children: null })).props as ComponentProps<
          typeof SelfServiceShell
        >,
      ),
      Brand({ branding, companyName: null, fiscalYearNo: null }),
    ]) {
      const html = renderToStaticMarkup(view);
      expect(html).toContain(branding.name);
      expect(html).toContain(branding.logo);
    }
    const mobile = AppShell({
      branding,
      companyName: null,
      fiscalYearNo: null,
      features: {
        books: true,
        invoicing: false,
        payroll: false,
        attendance: false,
        paidLeave: false,
      },
      children: null,
    });
    expect(JSON.stringify(mobile)).toContain(branding.name);
    expect(await generateMetadata()).toMatchObject({
      title: { default: branding.name, template: "%s | " + branding.name },
      icons: { icon: [{ url: branding.logo }] },
    });
    expect((await selfMetadata()).title.template).toContain(branding.name);
    expect(JSON.stringify(renderPolicyBlocks({}, branding.name))).toContain(branding.name);
    expect(JSON.stringify(renderPolicyBlocks())).toContain(DEFAULT_BRAND_NAME);
  });
  it("既定の表示名と印を使う", async () => {
    company.findFirst.mockResolvedValueOnce(null);
    const { getBranding } = await import("@niho-finance/db");
    const defaults = await getBranding({ company } as unknown as Db.Db);
    expect(defaults).toEqual({ name: "NIHO finance", logo: null, color: "#4b9e5e" });
    const html = renderToStaticMarkup(
      SignInFrame({ title: "ログイン", branding: defaults, children: null }),
    );
    expect(html).toContain("/icons/icon.svg");
    expect(html).toContain("NIHO finance");
  });
  it("画像を検査し、PNG で配る", async () => {
    expect(await normalizeBrandLogo(new File([], "undefined"))).toBeUndefined();
    const image = sharp({ create: { width: 12, height: 10, channels: 3, background: "blue" } });
    for (const format of ["png", "jpeg", "webp"] as const) {
      const data = await image.clone().toFormat(format).toBuffer();
      const logo = await normalizeBrandLogo(new File([new Uint8Array(data)], "logo"));
      expect(logo).toMatch(/^iVBOR/);
      company.findFirst.mockResolvedValue({ brandLogo: logo });
      const response = await GET(
        new Request("https://example.test/branding/logo?v=" + logoHash(logo!)),
      );
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("cache-control")).toContain("immutable");
      expect((await GET(new Request("https://example.test/branding/logo?v=old"))).status).toBe(404);
    }
    const wide = await image.resize(3000, 1500, { fit: "fill" }).png().toBuffer();
    const kept = await normalizeBrandLogo(new File([new Uint8Array(wide)], "logo.png"));
    expect(await sharp(Buffer.from(kept!, "base64")).metadata()).toMatchObject({
      width: 512,
      height: 256,
    });
    const cut = new Uint8Array(wide.subarray(0, wide.length / 2));
    for (const bytes of ["<svg/>", cut, new Uint8Array(10 * 1024 * 1024 + 1)]) {
      await expect(normalizeBrandLogo(new File([bytes], "logo.png"))).rejects.toThrow();
    }
  });
});
