import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { expect, it } from "vitest";
import { guessDocumentSplit, splitDocumentBytes } from "../lib/documents/split";

const checksum = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

it("finds two separated receipts, crops each and preserves the original photo", async () => {
  const paper = (background: string) =>
    sharp({
      create: { width: 110, height: 145, channels: 3, background },
    })
      .png()
      .toBuffer();
  const original = await sharp({
    create: { width: 340, height: 200, channels: 3, background: "#414141" },
  })
    .composite([
      { input: await paper("#ffffff"), left: 36, top: 22 },
      { input: await paper("#fff2df"), left: 190, top: 26 },
    ])
    .png()
    .toBuffer();
  const hash = checksum(original);
  const guess = await guessDocumentSplit(original, "image/png");
  expect(guess?.kind).toBe("photo");
  if (guess?.kind !== "photo") throw new Error("photo suggestions missing");
  expect(guess.boxes).toHaveLength(2);
  const files = await splitDocumentBytes(original, "image/png", guess);
  expect(files).toHaveLength(2);
  expect(new Set(files.map((part) => part.sha256)).size).toBe(2);
  expect(checksum(original)).toBe(hash);
});

it("copies PDF page ranges in order with stable bytes while keeping the original", async () => {
  const pdf = await PDFDocument.create();
  for (const width of [200, 250, 300]) pdf.addPage([width, 400]);
  const original = await pdf.save();
  const hash = checksum(original);
  const selection = { kind: "pdf" as const, breaks: [2] };
  const split = await splitDocumentBytes(original, "application/pdf", selection);
  expect(await guessDocumentSplit(original, "application/pdf")).toBeNull();
  const widths = await Promise.all(
    split.map(async ({ bytes }) =>
      (await PDFDocument.load(bytes)).getPages().map((page) => page.getWidth()),
    ),
  );
  expect(widths).toEqual([[200], [250, 300]]);
  expect(
    (await splitDocumentBytes(original, "application/pdf", selection)).map((file) => file.sha256),
  ).toEqual(split.map((file) => file.sha256));
  expect(checksum(original)).toBe(hash);
});
