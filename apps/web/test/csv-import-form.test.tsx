// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vitest";
import { CsvImportForm } from "../app/(app)/imports/csv/csv-import-form";
import type { CsvPreviewView } from "../app/(app)/imports/_lib/types";
import { genericCsvConfigSchema } from "@niho-finance/db";
const preview = vi.hoisted(() => vi.fn());
vi.mock("../app/(app)/imports/actions", () => ({ previewCsvImportAction: preview }));
vi.mock("../app/(app)/settings/shared-actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

it.each([true, false])("汎用で読めた明細の後ろに列対応を畳む（推定 %s）", async (guessed) => {
  const config = genericCsvConfigSchema.parse({
    columns: { date: 0, description: 1, amount: 2 },
    invertSign: true,
  });
  const data: CsvPreviewView = {
    config,
    guessed,
    walletId: "card",
    fileName: "card.csv",
    byteSize: 100,
    format: "generic",
    detectedFormat: null,
    encoding: "utf-8",
    suggestedColumns: null,
    unmappedDirection: null,
    directionError: null,
    directionValues: [],
    summary: {
      firstRow: 2,
      depositCount: 0,
      withdrawalCount: 1,
      deposit: "0",
      withdrawal: "1000",
      ignoredCount: 0,
    },
    table: [
      ["日付", "摘要", "金額"],
      ["2026/12/01", "利用", "1000"],
    ],
    columnCount: 3,
    rows: [
      {
        externalId: "one",
        txnDate: "2026-12-01",
        descriptionRaw: "利用",
        counterpartyRaw: null,
        amount: "-1000",
        balanceAfter: null,
        duplicate: false,
      },
    ],
    rowCount: 1,
    duplicateCount: 0,
    failures: [],
    warnings: [],
    period: null,
    openingBalance: null,
    closingBalance: null,
    alreadyImported: null,
  };
  preview.mockResolvedValue({ ok: true, data });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <CsvImportForm
          wallets={[
            {
              id: "card",
              kind: "card",
              kindLabel: "カード",
              name: "架空カード",
              importer: null,
              config: null,
            },
          ]}
          walletOptions={{
            accounts: [],
            segments: [],
            books: true,
            showSegments: false,
            foundedOn: null,
          }}
          onCreated={vi.fn()}
          formats={[]}
          initialWalletId="card"
          section={0}
          accountLabel={null}
          accountProblem={null}
          file={new File([""], "card.csv")}
          onImported={vi.fn()}
          onBack={vi.fn()}
        />,
      );
      await Promise.resolve();
    });
    const details = host.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toBe("列の対応を変える");
    expect(details.querySelector<HTMLInputElement>("input[id$='-invert']")?.checked).toBe(true);
    expect(
      host.querySelector("[aria-label='明細のプレビュー']")?.compareDocumentPosition(details),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(host.querySelector("select[id$='-wallet'] option:last-child")?.textContent).toBe(
      "口座を追加",
    );
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
