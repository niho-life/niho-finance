import type * as Database from "@niho-finance/db";
import { describe, expect, it, vi } from "vitest";
import type { DocumentStorage } from "@niho-finance/storage/types";
import { evidenceMailDomains } from "../lib/evidence-mail/domains";
import { importEvidenceEmail, isInlineDecorativeImage } from "../lib/evidence-mail/import";

vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof Database>()),
  findDocumentBySha256: () => null,
  registerDocument: (_db: Database.Db, file: { sha256: string }) => ({
    document: { ...file, id: file.sha256 },
  }),
  attachEmailDocument: vi.fn(),
  appendAuditLog: vi.fn(),
}));

describe("statement attachments", () => {
  const statement =
    "1,03,0,080101,080101,080101,9999,架空銀行,999,架空支店,000,1,1234567,架空口座,1,0,0,\n" +
    "2,00001,080101,080101,1,11,100,0,,,,,,,,,,入金,\n8,1,100,0,0,1,100\n9";
  async function receive(parts: string[][], failInspection = false) {
    const create = vi.fn<(input: { data: { skippedAttachments: number } }) => void>();
    const findUnique = vi.fn().mockResolvedValue(null);
    const update = vi.fn();
    const db = {
      documentEmail: { findUnique, create },
      document: {
        findFirst: () => null,
        findUniqueOrThrow: () => ({ statementSections: null }),
        update,
      },
      wallet: {
        findMany: () => {
          if (failInspection) throw new Error("inspection failed");
          return [];
        },
      },
      importBatch: { findMany: () => [] },
      $queryRaw: vi.fn(),
    } as unknown as Database.Db;
    const storage = { write: vi.fn() } as unknown as DocumentStorage;
    const body = parts
      .map(
        ([name, mime, content]) =>
          `--part\r\nContent-Type: ${mime}\r\nContent-Disposition: attachment; filename="${name}"\r\n` +
          `Content-Transfer-Encoding: base64\r\n\r\n${Buffer.from(content!).toString("base64")}\r\n`,
      )
      .join("");
    const raw = Buffer.from(
      "From: statements@bank.example\r\nSubject: Notice\r\n" +
        'Content-Type: multipart/mixed; boundary="part"\r\n\r\n' +
        "--part\r\nContent-Type: text/plain\r\n\r\nhello\r\n" +
        body +
        "--part--\r\n",
    );
    const deliver = () => importEvidenceEmail(db, storage, raw, "automatic", "job");
    const result = await deliver();
    return { result, data: create.mock.calls[0]![0].data, deliver, findUnique, update };
  }

  it.each([
    ["data.csv", "text/csv"],
    ["data.txt", "text/plain"],
    ["data.txt", "application/octet-stream"],
  ])("keeps %s (%s) out of the reader", async (name, mime) => {
    const { result, data, update } = await receive([[name, mime, statement]]);
    expect(update).toHaveBeenCalledWith({
      where: { id: result.statements[0]!.id },
      data: { statementSections: 1 },
    });
    expect(result).toMatchObject({
      statements: [{ fileName: name }],
      attachments: [],
      readAsMessage: false,
    });
    expect(data).toMatchObject({
      channel: "automatic",
      skippedAttachments: 0,
      needsOriginal: false,
    });
  });

  it("keeps an invoice CSV and skips ordinary text", async () => {
    const { result, data } = await receive([
      ["invoice.csv", "text/csv", "品名,単価,個数\n商品,100,2"],
      ["note.txt", "text/plain", "hello"],
    ]);
    expect(result).toMatchObject({
      statements: [],
      attachments: [{ mime: "text/csv" }],
      readAsMessage: true,
    });
    expect(data.skippedAttachments).toBe(1);
  });

  it("fails, to be retried, when the inspection cannot reach the database", async () => {
    await expect(receive([["data.txt", "text/plain", statement]], true)).rejects.toThrow(
      "inspection failed",
    );
  });

  it("returns the saved statement again on delivery retry", async () => {
    const { result, findUnique, deliver } = await receive([["data.txt", "text/plain", statement]]);
    findUnique.mockResolvedValue({
      documentId: result.id,
      readAsMessage: false,
      attachments: [
        {
          document: {
            id: result.statements[0]!.id,
            statementSections: 1,
            mime: "text/csv",
            originalName: "data.txt",
          },
        },
      ],
    });
    expect(await deliver()).toEqual({ ...result, duplicate: true });
  });

  it("reads the PDF alongside the message and excludes the statement", async () => {
    const { result } = await receive([
      ["data.csv", "text/csv", statement],
      ["receipt.pdf", "application/pdf", "%PDF-1.7"],
    ]);
    expect(result).toMatchObject({
      statements: [{ fileName: "data.csv" }],
      attachments: [{ mime: "application/pdf" }],
      readAsMessage: true,
    });
  });
});

describe("mail receipt attachments", () => {
  it("recognizes related inline images, which the combined reader now keeps for classification", () => {
    expect(
      isInlineDecorativeImage({
        mime: "application/pdf",
        related: true,
        disposition: "inline",
      }),
    ).toBe(false);
    expect(
      isInlineDecorativeImage({ mime: "image/png", related: true, disposition: "inline" }),
    ).toBe(true);
  });

  it("keeps ordinary image attachments", () => {
    expect(
      isInlineDecorativeImage({ mime: "image/jpeg", related: false, disposition: "attachment" }),
    ).toBe(false);
  });

  it("recognizes inline images when the parser omits related metadata", () => {
    expect(isInlineDecorativeImage({ mime: "image/png", disposition: "inline" })).toBe(true);
  });
});

describe("original links in evidence mail", () => {
  it("returns only host names across the text and HTML, without opening the links", () => {
    const result = evidenceMailDomains(
      "billing@sender.example",
      "https://sender.example/dl?token=example https://partner.example/path。",
      '<a href="https://sender.example@other.example/receipt">原本</a>',
    );
    expect(result).toEqual({
      senderDomain: "sender.example",
      linkDomains: ["sender.example", "partner.example", "other.example"],
    });
  });
});
