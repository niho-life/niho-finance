import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DocumentPreview } from "../app/(app)/documents/_components/document-preview";
import { accountLabel } from "../app/(app)/entries/_components/form-kit";
import { displayActor } from "../lib/format";

describe("screen labels", () => {
  it("uses account names and user-facing system actor labels", () => {
    const account = { code: "5330", name: "消耗品費", isActive: true };
    expect(accountLabel(account)).toBe("消耗品費");
    expect(accountLabel({ ...account, isActive: false })).toBe("消耗品費（無効）");
    expect(accountLabel(account, [account, { ...account, code: "5340" }])).toBe("消耗品費（5330）");
    expect(displayActor("system")).toBe("自動");
    expect(displayActor("owner@example.test")).toBe("owner@example.test");
  });

  it("keeps evidence identifiers and model name inside collapsed details", () => {
    const sha256 = "a".repeat(64);
    const html = renderToStaticMarkup(
      <DocumentPreview
        id="doc-example-id"
        title="receipt.pdf"
        mime="application/pdf"
        byteSize={1_024}
        sha256={sha256}
        readModel="reader-example-model"
      />,
    );
    const start = html.indexOf("<details");
    const end = html.indexOf("</details>", start) + "</details>".length;
    const details = html.slice(start, end);

    expect(start).toBeGreaterThanOrEqual(0);
    expect(html.slice(0, start)).not.toContain(sha256);
    expect(details).toContain("保存・読み取り情報");
    expect(details).toContain("min-h-11");
    expect(details).toContain(sha256);
    expect(details).toContain("doc-example-id");
    expect(details).toContain("reader-example-model");
  });
});
