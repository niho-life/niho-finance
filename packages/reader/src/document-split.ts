import { z } from "zod";

export const MAX_SPLIT_PARTS = 50;

export const splitBoxSchema = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().min(0.025).max(1),
    height: z.number().min(0.025).max(1),
  })
  .refine(
    (box) => box.x + box.width <= 1.000001 && box.y + box.height <= 1.000001,
    "レシートの枠を画像の中に収めてください",
  );

export type SplitBox = z.infer<typeof splitBoxSchema>;

export const documentSplitSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("photo"),
    boxes: z.array(splitBoxSchema).min(2).max(MAX_SPLIT_PARTS),
  }),
  z.object({
    kind: z.literal("pdf"),
    breaks: z
      .array(z.number().int().min(2))
      .min(1)
      .max(MAX_SPLIT_PARTS - 1)
      .refine(
        (breaks) => breaks.every((page, index) => index === 0 || page > breaks[index - 1]!),
        "分けるページを順番に選んでください",
      ),
  }),
]);

export type DocumentSplit = z.infer<typeof documentSplitSchema>;

export function documentSplitCount(split: DocumentSplit): number {
  return split.kind === "photo" ? split.boxes.length : split.breaks.length + 1;
}

/** Bright, separated paper photographed on a darker background. Ambiguous scenes get no proposal. */
export function receiptBoxes(luminance: Uint8Array, width: number, height: number): SplitBox[] {
  if (width < 8 || height < 8 || luminance.length !== width * height) return [];
  const border: number[] = [];
  for (let x = 0; x < width; x += 1) {
    border.push(luminance[x]!, luminance[(height - 1) * width + x]!);
  }
  for (let y = 1; y < height - 1; y += 1) {
    border.push(luminance[y * width]!, luminance[y * width + width - 1]!);
  }
  border.sort((a, b) => a - b);
  const background = border[Math.floor(border.length * 0.75)]!;
  if (background > 205) return [];
  const threshold = Math.max(158, background + 32);
  const visited = new Uint8Array(luminance.length);
  const boxes: SplitBox[] = [];

  for (let cursor = 0; cursor < luminance.length; cursor += 1) {
    if (visited[cursor] || luminance[cursor]! < threshold) continue;
    const queue = [cursor];
    visited[cursor] = 1;
    let left = cursor % width,
      right = left;
    let top = Math.floor(cursor / width),
      bottom = top;
    function enqueue(index: number) {
      if (visited[index] || luminance[index]! < threshold) return;
      visited[index] = 1;
      queue.push(index);
    }
    for (let index = 0; index < queue.length; index += 1) {
      const point = queue[index]!;
      const x = point % width;
      const y = Math.floor(point / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      if (x > 0) enqueue(point - 1);
      if (x + 1 < width) enqueue(point + 1);
      if (y > 0) enqueue(point - width);
      if (y + 1 < height) enqueue(point + width);
    }
    const spanX = right - left + 1;
    const spanY = bottom - top + 1;
    const area = spanX * spanY;
    if (
      area < luminance.length * 0.045 ||
      spanX < width * 0.12 ||
      spanY < height * 0.12 ||
      queue.length / area < 0.52 ||
      left === 0 ||
      top === 0 ||
      right === width - 1 ||
      bottom === height - 1
    )
      continue;
    boxes.push({ x: left / width, y: top / height, width: spanX / width, height: spanY / height });
  }
  if (boxes.length < 2 || boxes.length > MAX_SPLIT_PARTS) return [];
  return boxes.sort((a, b) => a.y - b.y || a.x - b.x);
}

/** A repeated heading is insufficient; a different visible document number marks a new document. */
export function pdfSplitBreaks(pageText: readonly string[]): number[] {
  const breaks: number[] = [];
  let previous: string | undefined;
  for (const [index, raw] of pageText.entries()) {
    const text = raw.normalize("NFKC");
    const number = /(?:領収書|請求書)\s*(?:番号|No\.?)[：:\s]*([A-Z\d][A-Z\d-]+)/i.exec(text)?.[1];
    if (!number) continue;
    if (previous && number !== previous) breaks.push(index + 1);
    previous = number;
  }
  return breaks.length < MAX_SPLIT_PARTS ? breaks : [];
}
