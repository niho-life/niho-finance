import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DocumentPreview } from "../app/(app)/documents/_components/document-preview";
import { EntryHistory } from "../app/(app)/entries/_components/entry-history";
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
    expect(displayActor("integration:01K0")).toBe("外部連携");
  });

  it("names every operation of an entry's history without the internal action", () => {
    const labels = ["journal_entry.external_number", "journal_entry.not_named_yet"].map(
      (action) => {
        const html = renderToStaticMarkup(
          <EntryHistory
            rows={[
              {
                id: "row",
                entryId: "entry",
                at: new Date("2026-12-20T00:00:00Z"),
                action,
                actor: "owner@example.test",
                entryNo: 1,
                reason: null,
                before: null,
                after: null,
              },
            ]}
          />,
        );
        expect(html).not.toContain("journal_entry");
        return /font-bold md:text-left">([^<]*)/.exec(html)?.[1];
      },
    );
    expect(labels).toEqual(["先方番号の記録", "変更"]);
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
