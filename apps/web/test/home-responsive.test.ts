import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CashCard } from "../app/(app)/_home/cash-card";
import { HOME_ACTION_LABELS, HOME_ACTION_LINKS } from "../app/(app)/_home/home-actions";
import { HOME_MOBILE_ORDER } from "../app/(app)/_home/home-layout";
import { EvidencePreview } from "../app/(app)/entries/_components/expense-record-flow";
import {
  DESKTOP_CREATE_ITEMS,
  PHONE_CAMERA_INPUT,
  PHONE_CREATE_ITEMS,
} from "@/components/app-shell/create-menu";

describe("home task entry points", () => {
  it("keeps the four PC actions in the designed order and routes", () => {
    expect(HOME_ACTION_LINKS.map(({ label, href }) => [label, href])).toEqual([
      ["経費を記録", "/record?type=expense"],
      ["請求書を作る", "/invoices/new"],
      ["売上を記録", "/record?type=income"],
    ]);
    expect(HOME_ACTION_LABELS).toEqual([
      "経費を記録",
      "請求書を作る",
      "売上を記録",
      "証憑をドロップ",
    ]);
  });

  it("uses the mobile summary order without changing the PC grid nodes", () => {
    expect(HOME_MOBILE_ORDER).toEqual({
      cash: "order-1",
      actions: "order-2",
      profit: "order-3",
      cashflow: "order-4",
    });
  });
});

describe("phone capture and narrow evidence views", () => {
  it("starts the phone create menu with camera capture while keeping the desktop menu", () => {
    expect(PHONE_CREATE_ITEMS[0]).toEqual({ kind: "camera", label: "証憑を撮影" });
    expect(PHONE_CAMERA_INPUT).toEqual({ accept: "image/*", capture: "environment" });
    expect(DESKTOP_CREATE_ITEMS[0]).toMatchObject({
      kind: "link",
      label: "経費",
      href: "/record?type=expense",
    });
  });

  it("collapses wallet details on phones and leaves them expanded on PC", () => {
    const html = renderToStaticMarkup(
      createElement(CashCard, {
        total: 1_333_300n,
        asOf: "2026-12-15",
        owed: null,
        wallets: [
          {
            walletId: "wallet-example",
            name: "サンプル銀行",
            kind: "bank",
            balance: 1_333_300n,
            lastActivityAt: null,
            pendingCount: 0,
            bankApiStatus: null,
            statement: null,
          } as never,
        ],
      }),
    );
    expect(html).toContain("口座内訳");
    expect(html).toContain("md:hidden");
    expect(html).toContain("hidden md:block");
  });

  it("limits the original height on narrow expense entry and restores the PC preview", () => {
    const html = renderToStaticMarkup(
      createElement(EvidencePreview, {
        evidence: {
          id: "document-example",
          title: "領収書.pdf",
          mime: "application/pdf",
        } as never,
      }),
    );
    expect(html).toContain("証憑の原本");
    expect(html).toContain("h-[30vh]");
    expect(html).toContain("lg:h-[70vh]");
  });
});
