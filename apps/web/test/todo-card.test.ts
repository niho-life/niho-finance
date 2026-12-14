import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TodoCard, type TodoRow } from "../app/(app)/_home/todo-card";

describe("home todo summary", () => {
  it("shows the action count, breakdown, and nearest deadlines", () => {
    const rows: TodoRow[] = [
      {
        key: "deadline-later",
        badge: "12/20",
        tone: "date",
        label: "届出 B",
        href: "/calendar",
        dueDate: "2026-12-20",
      },
      {
        key: "pending-statements",
        badge: "3",
        tone: "count",
        label: "未処理の明細",
        href: "/statements",
      },
      {
        key: "deadline-sooner",
        badge: "12/18",
        tone: "date",
        label: "届出 A",
        href: "/calendar",
        dueDate: "2026-12-18",
      },
    ];
    const html = renderToStaticMarkup(
      createElement(TodoCard, { title: "要対応", summary: true, rows }),
    );

    expect(html).toContain("要対応");
    expect(html).toContain("5 件");
    expect(html).toContain("期限の近い項目");
    expect(html.indexOf("2026/12/18")).toBeLessThan(html.indexOf("2026/12/20"));
    expect(html).toContain("未処理の明細");
  });
});
