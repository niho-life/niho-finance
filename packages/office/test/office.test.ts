import { expect, it } from "vitest";
import iconv from "iconv-lite";
import { readOffice, writeOffice, OfficeError } from "../src";
import { numberLabels } from "../src/numbering";
import { word, zip } from "./fixtures";

const utf = (s: string) => new TextEncoder().encode(s);
it("引用符、行ごとの長さ、改行と BOM を保つ", () => {
  const bytes = utf('\ufeff"甲","あ""い",\r\n"改\n行",a\r\n末');
  const body = readOffice("csv", bytes);
  expect(body).toEqual({
    kind: "csv",
    encoding: "UTF-8",
    rows: [["甲", 'あ"い', ""], ["改\n行", "a"], ["末"]],
  });
  const rows = [
    { from: 0, cells: null },
    { from: 1, cells: ["改\n行", "a,b", ""] },
    { from: 2, cells: null },
  ];
  const result = writeOffice("csv", bytes, { kind: "csv", columns: [0, 1, 2], rows });
  expect(result).toEqual(utf('\ufeff"甲","あ""い",\r\n"改\n行","a,b"\r\n末'));
  expect(
    writeOffice("csv", bytes, {
      kind: "csv",
      columns: [1, 0, 2],
      rows: rows.map((row) => ({ ...row, cells: null })),
    }),
  ).toEqual(utf('\ufeff"あ""い","甲",\r\na,"改\n行"\r\n,末'));
});
it("Shift_JIS と改行を保ち、変換できない文字を示す", () => {
  const bytes = iconv.encode("甲\r\n乙\r\n丙\n", "cp932");
  expect(readOffice("text", bytes)).toEqual({
    kind: "text",
    text: "甲\n乙\n丙\n",
    encoding: "Shift_JIS",
  });
  expect(writeOffice("text", bytes, { kind: "text", text: "甲\n乙\n丙\n" })).toBe(bytes);
  expect(writeOffice("text", bytes, { kind: "text", text: "甲\n乙" })).toEqual(
    iconv.encode("甲\r\n乙", "cp932"),
  );
  expect(() => writeOffice("text", bytes, { kind: "text", text: "𠮷😀" })).toThrow(
    "Shift_JIS にない文字があります: 𠮷、😀",
  );
  expect(() => readOffice("text", Uint8Array.of(255, 254, 1))).toThrow(OfficeError);
});
it("Shift_JIS の CSV の引用と末尾改行を保つ", () => {
  const bytes = iconv.encode('"甲",乙\r\n', "cp932");
  const edit = { kind: "csv" as const, columns: [0, 1], rows: [{ from: 0, cells: ["甲", "丙"] }] };
  expect(writeOffice("csv", bytes, edit)).toEqual(iconv.encode('"甲",丙\r\n', "cp932"));
  expect(() =>
    writeOffice("csv", bytes, { ...edit, rows: [{ from: 0, cells: ["甲", "𠮷"] }] }),
  ).toThrow("Shift_JIS にない文字");
});
it("XML の深さと Strict 形式を拒む", () => {
  const deep = "<a>".repeat(201) + "</a>".repeat(201);
  expect(() => readOffice("word", zip({ "_rels/.rels": deep }))).toThrow("大きすぎる");
  expect(() =>
    readOffice(
      "word",
      zip({ "_rels/.rels": '<a xmlns="http://purl.oclc.org/ooxml/wordprocessingml/main"/>' }),
    ),
  ).toThrow("この Word は編集できない形式です");
});
it("ZIP・XML の不正な入力を拒む", () => {
  const broken = word().slice(0, -3);
  const forged = zip({ a: "data" });
  const view = new DataView(forged.buffer, forged.byteOffset, forged.length);
  view.setUint32(22, 2, true);
  view.setUint32(view.getUint32(forged.length - 6, true) + 24, 2, true);
  for (const bytes of [
    broken,
    forged,
    zip({ "a/../b": "x" }),
    zip({ "/a": "z" }),
    zip({ a: "a", A: "b" }),
    zip({ "_rels/.rels": "<!DOCTYPE root><root/>" }),
  ])
    expect(() => readOffice("word", bytes)).toThrow("中身を正しく読めませんでした");
  expect(() => readOffice("word", zip({ "word/VBAProject.bin": "w" }))).toThrow("マクロ");
  expect(() => readOffice("word", Buffer.from("d0cf11e0a1b11ae1", "hex"))).toThrow("パスワード");
  const encrypted = zip({ a: "x" });
  const header = new DataView(encrypted.buffer, encrypted.byteOffset, encrypted.length);
  header.setUint16(6, 1, true);
  expect(() => readOffice("word", encrypted)).toThrow("パスワード");
  const huge = zip({ a: "x" });
  new DataView(huge.buffer, huge.byteOffset, huge.length).setUint32(
    huge.length - 22 - 47 + 24,
    101 * 1024 * 1024,
    true,
  );
  expect(() => readOffice("word", huge)).toThrow("大きすぎる");
});
it("番号の形式と同じ group の継続、再開と下位の戻り", () => {
  const level = { start: 1, format: "decimal", restart: false, text: "%1", legal: false };
  const levels = [level, { ...level, text: "%1.%2" }];
  const list = [
    ["a", 0],
    ["b", 1],
    ["b", 1],
    ["b", 0],
    ["a", 1],
    ["c", 0],
    ["c", 0],
  ] as const;
  expect(
    numberLabels(
      list.map(([id, level]) => ({ id, level })),
      {
        a: { group: "1", levels },
        b: { group: "1", levels },
        c: { group: "1", levels: [{ ...level, restart: true, start: 5 }] },
      },
    ),
  ).toEqual(["1", "1.1", "1.2", "2", "2.1", "5", "6"]);
  const examples = {
    decimalZero: "01",
    decimalFullWidth: "１",
    decimalFullWidth2: "１",
    decimalEnclosedCircle: "①",
    decimalEnclosedParen: "⑴",
    japaneseCounting: "一",
    chineseCountingThousand: "一",
    japaneseLegal: "壱",
    aiueo: "ｱ",
    aiueoFullWidth: "ア",
    iroha: "ｲ",
    irohaFullWidth: "イ",
    lowerLetter: "a",
    upperLetter: "A",
    lowerRoman: "i",
    upperRoman: "I",
    none: "",
    unknown: "1",
  };
  for (const [format, label] of Object.entries(examples))
    expect(
      numberLabels([{ id: "1", level: 0 }], {
        "1": { group: "1", levels: [{ ...level, format }] },
      }),
    ).toEqual([label]);
});
