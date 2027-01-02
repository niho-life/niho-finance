// Requires features: library
import { describe, expect, it } from "vitest";
import { libraryMime } from "@niho-finance/storage/library-mime";

function zip(...names: string[]) {
  const entries: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const name of names) {
    const local = Buffer.alloc(30);
    const central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    central.writeUInt32LE(0x02014b50);
    local.writeUInt16LE(name.length, 26);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    entries.push(local, Buffer.from(name));
    directory.push(central, Buffer.from(name));
    offset += local.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...entries, ...directory, end]);
}

function compound(stream: string) {
  return Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.from(stream, "utf16le")]);
}

describe("資料の形式", () => {
  it.each([
    ["docx", "word/document.xml"],
    ["xlsx", "xl/workbook.xml"],
    ["pptx", "ppt/presentation.xml"],
  ])("目次で %s を判定する", (extension, name) => {
    const file = zip("[Content_Types].xml", name);
    expect(libraryMime("a." + extension, file)).toContain("openxmlformats");
    expect(() => libraryMime("a.zip", file)).toThrow("ファイルの中身が形式と合いません");
    expect(() => libraryMime("a." + extension, zip(name, "word/vbaProject.bin"))).toThrow(
      "マクロの入ったファイルは置けません",
    );
  });
  it.each([
    ["doc", "WordDocument"],
    ["xls", "Workbook"],
    ["ppt", "PowerPoint Document"],
  ])("複合ファイル %s を見る", (extension, stream) => {
    expect(libraryMime("a." + extension, compound(stream))).toMatch(/^application\//);
    expect(() => libraryMime("a." + extension, compound(stream + "_VBA_PROJECT"))).toThrow(
      "マクロの入ったファイルは置けません",
    );
    expect(() => libraryMime("a." + extension, compound("wrong"))).toThrow(
      "ファイルの中身が形式と合いません",
    );
  });
  it("壊れた目次を拒む", () => {
    const file = zip("word/document.xml");
    expect(() => libraryMime("a.docx", file.subarray(0, -1))).toThrow(
      "ファイルの中身が形式と合いません",
    );
    file.writeUInt32LE(0xffffffff, file.length - 10);
    expect(() => libraryMime("a.docx", file)).toThrow("ファイルの中身が形式と合いません");
  });
  it("形式と名前を照合する", () => {
    expect(libraryMime("a.pdf", Buffer.from("%PDF-1.7"))).toBe("application/pdf");
    expect(libraryMime("a.jpg", Buffer.from([255, 216, 255]))).toBe("image/jpeg");
    expect(libraryMime("a.md", Buffer.from("資料"))).toBe("text/markdown");
    // 「取引日」in Shift_JIS, as Excel saves it
    expect(libraryMime("a.csv", Buffer.from("8ee688f8 93fa 0a".replaceAll(" ", ""), "hex"))).toBe(
      "text/csv",
    );
    expect(() => libraryMime("a.txt", Buffer.from([0, 1, 2]))).toThrow(
      "ファイルの中身が形式と合いません",
    );
    expect(libraryMime("a.zip", zip("a.txt"))).toBe("application/zip");
    expect(() => libraryMime("a.png", Buffer.from("%PDF-1.7"))).toThrow(
      "ファイルの中身が形式と合いません",
    );
    expect(() => libraryMime("a.svg", Buffer.from("<svg>"))).toThrow(
      "この形式のファイルは置けません",
    );
  });
});
