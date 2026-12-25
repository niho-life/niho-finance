import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HomeMetric } from "../app/(app)/_home/home-metric";
import { EvidencePreview } from "../app/(app)/entries/_components/expense-record-flow";
import {
  DESKTOP_CREATE_ITEMS,
  PHONE_CAMERA_INPUT,
  phoneCameraPrimaryClass,
  PHONE_CREATE_ITEMS,
  CreateLinks,
} from "@/components/app-shell/create-menu";

describe("home metrics", () => {
  it("links the compact balance to the report without wallet details", () => {
    const html = renderToStaticMarkup(
      createElement(HomeMetric, {
        href: "/reports/cash",
        label: "現預金",
        value: "1,333,300",
        unit: "円",
        detail: "1 口座",
      }),
    );
    expect(html).toContain('href="/reports/cash"');
    expect(html).toContain("1,333,300");
    expect(html).toContain("1 口座");
    expect(html).not.toContain("口座内訳");
  });
});

describe("phone capture and narrow evidence views", () => {
  it("starts the phone create menu with camera capture while keeping the desktop menu", () => {
    expect(PHONE_CREATE_ITEMS[0]).toEqual({ kind: "camera", label: "証憑を撮影" });
    expect(PHONE_CREATE_ITEMS[1]).toEqual({ kind: "photos", label: "写真を選ぶ" });
    expect([...DESKTOP_CREATE_ITEMS, ...PHONE_CREATE_ITEMS]).not.toContainEqual(
      expect.objectContaining({ href: "/invoices/new" }),
    );
    expect(PHONE_CAMERA_INPUT).toEqual({ accept: "image/*", capture: "environment" });
    expect(phoneCameraPrimaryClass).toContain("bg-primary");
    expect(phoneCameraPrimaryClass).toContain("text-white");
    expect(DESKTOP_CREATE_ITEMS[0]).toMatchObject({
      kind: "link",
      label: "経費",
      href: "/record?type=expense",
    });
  });

  it("shows the continued camera action as a secondary button", () => {
    const html = renderToStaticMarkup(
      createElement(CreateLinks, {
        items: [PHONE_CREATE_ITEMS[0]!],
        close: () => undefined,
        camera: { capturing: false, continuing: true, onCapture: () => undefined },
      }),
    );
    expect(html).toContain("続けて撮る");
    // 「確認して記録」 is the primary button after a deposit (05 §1.1).
    expect(html).not.toContain("bg-primary");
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
