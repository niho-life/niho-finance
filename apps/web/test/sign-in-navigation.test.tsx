import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { CompanyShell } from "@/components/app-shell/company-shell";
import type { CurrentUser } from "@/lib/authz";
import MorePage from "../app/(app)/more/page";
import ForbiddenPage from "../app/forbidden/page";

const viewer: CurrentUser = {
  state: "registered",
  role: "viewer",
  name: null,
  email: "viewer@example.com",
  id: "viewer",
};
vi.mock("@/features", () => ({ features: [] }));
vi.mock("@/lib/branding", () => ({
  loadBranding: () => ({ name: "NIHO Office", logo: null, color: "#4b9e5e" }),
}));
vi.mock("@/lib/shell", () => ({ loadShell: () => ({}) }));
vi.mock("@/lib/actions", () => ({ loadActions: () => ({ total: 0 }) }));
vi.mock("@/lib/data", () => ({
  loadCompanyFeatures: () => ({}),
  loadNavigationFeatures: () => ({}),
}));
vi.mock("@/lib/authz", () => ({
  currentUser: () => ({ ...viewer, role: "owner" }),
  payrollVisibility: () => ({ payrollDetail: false }),
}));
vi.mock("@/components/app-shell/use-navigation-pathname", () => ({
  useNavigationPathname: () => "/books",
}));
vi.mock("@/components/app-shell/nav-pending-hint", () => ({ NavPendingHint: () => null }));

afterEach(() => vi.unstubAllEnvs());

function configure() {
  vi.stubEnv("NIHO_FINANCE_IAP_AUDIENCE", "");
  vi.stubEnv("NIHO_FINANCE_APP_URL", "https://example.com");
  vi.stubEnv("NIHO_FINANCE_HANDOFF_SECRET", "a".repeat(32));
  vi.stubEnv("NIHO_FINANCE_HANDOFF_SYSTEM_URL", "https://system.example.com");
}

it("shows logout in both viewer navigations for self-hosted sign-in", async () => {
  configure();
  const render = async () =>
    renderToStaticMarkup(await CompanyShell({ user: viewer, children: null }));
  const html = await render();
  expect(html).not.toContain('href="/more"');
  expect(html).not.toContain('href="/settings"');
  const navs = html.match(/<nav[^>]*>.*?<\/nav>/gu)!;
  expect(navs).toHaveLength(2);
  for (const nav of navs) {
    expect(nav).toContain('action="/sign-out"');
    expect(nav).toContain('method="post"');
    expect(nav).toContain("ログアウト");
  }
  expect(navs[1]).toContain("grid-cols-5");
  vi.stubEnv("NIHO_FINANCE_HANDOFF_SECRET", "");
  vi.stubEnv("NIHO_FINANCE_HANDOFF_SYSTEM_URL", "");
  vi.stubEnv("NIHO_FINANCE_IAP_AUDIENCE", "audience");
  expect(await render()).not.toContain("ログアウト");
  vi.stubEnv("NIHO_FINANCE_IAP_AUDIENCE", "");
  vi.stubEnv("NIHO_FINANCE_ACCESS_TEAM", "example-team");
  vi.stubEnv("NIHO_FINANCE_ACCESS_AUDIENCE", "a".repeat(64));
  vi.stubEnv("NIHO_FINANCE_FIRST_OWNER", "owner@example.com");
  expect((await render()).match(/ログアウト/gu)).toHaveLength(2);
  expect(
    renderToStaticMarkup(
      await ForbiddenPage({
        searchParams: Promise.resolve({ reason: "unregistered" }),
        params: Promise.resolve({}),
      }),
    ),
  ).toContain("別のアカウントでログイン");
});

it("places logout after settings with matching row styles", async () => {
  configure();
  const sidebar = renderToStaticMarkup(
    await CompanyShell({ user: { ...viewer, role: "owner" }, children: null }),
  );
  const more = renderToStaticMarkup(await MorePage());
  for (const html of [sidebar, more]) {
    const settings = html.match(/<a [^>]*href="\/settings"[^>]*>/u)![0];
    const logout = html.match(/<form [^>]*action="\/sign-out"[^>]*>.*?<\/form>/u)![0];
    expect(html.indexOf(logout)).toBeGreaterThan(html.indexOf(settings));
    expect(logout).toContain("ログアウト");
    for (const style of settings.match(/class="([^"]+)"/u)![1]!.split(" ")) {
      expect(logout).toContain(style);
    }
  }
  expect(sidebar.split('action="/sign-out"')[1]).toContain("<svg");
});

it("offers a switch of accounts on the unregistered page", async () => {
  configure();
  const html = renderToStaticMarkup(
    await ForbiddenPage({
      searchParams: Promise.resolve({ reason: "unregistered" }),
      params: Promise.resolve({}),
    }),
  );
  expect(html).toContain('action="/sign-out"');
  expect(html).toContain("別のアカウントでログイン");
});
