import { attr, child, children, part, W, type Xml, type relations } from "./xml";
import type { WordMark, WordNumbering, WordLevel } from "./types";

export const wa = (node: Xml | undefined, name: string) => attr(node, name, W);
export const val = (node: Xml | undefined, name: string) => wa(child(node, name), "val");
export function on(node: Xml | undefined) {
  return !!node && !["0", "false", "off", "none"].includes(wa(node, "val") ?? "");
}
export const marks = { bold: "b", italic: "i", underline: "u", strike: "strike" } as const;
export const markTypes = Object.keys(marks) as (keyof typeof marks)[];

function levels(node: Xml | undefined, defaults: WordLevel[] = []) {
  const result = defaults.slice();
  for (const level of children(node, "lvl")) {
    const index = Number(wa(level, "ilvl"));
    if (!Number.isInteger(index) || index < 0 || index > 8) continue;
    const original = defaults[index];
    result[index] = {
      start: Number(val(level, "start") ?? original?.start ?? 1),
      restart: false,
      format: val(level, "numFmt") ?? original?.format ?? "decimal",
      text: val(level, "lvlText") ?? original?.text ?? "%" + (index + 1),
      legal: child(level, "isLgl") ? on(child(level, "isLgl")) : (original?.legal ?? false),
    };
  }
  return result;
}

export function wordStyles(files: Map<string, Uint8Array>, rel: ReturnType<typeof relations>) {
  function optional(name: string) {
    const path = rel(name);
    return path ? part(files, path, W, name) : undefined;
  }
  const root = optional("styles");
  const styles = new Map(children(root, "style").map((s) => [wa(s, "styleId"), s]));
  const defaultStyle = children(root, "style").find(
    (s) => wa(s, "type") === "paragraph" && ["1", "true"].includes(wa(s, "default") ?? ""),
  );
  const defaults = child(root, "docDefaults");
  function chain(id: string | undefined) {
    const list: Xml[] = [];
    const seen = new Set<string>();
    while (id && !seen.has(id)) {
      seen.add(id);
      const style = styles.get(id);
      if (!style) break;
      list.push(style);
      id = val(style, "basedOn");
    }
    return list;
  }
  function paragraph(pPr: Xml | undefined) {
    const inherited = chain(val(pPr, "pStyle") ?? wa(defaultStyle, "styleId"));
    const properties = [
      pPr,
      ...inherited.map((s) => child(s, "pPr")),
      child(child(defaults, "pPrDefault"), "pPr"),
    ];
    const find = (name: string) => properties.map((p) => child(p, name)).find(Boolean);
    const outline = Number(wa(find("outlineLvl"), "val"));
    // Word keeps the English name of its own styles in every language.
    const title = inherited.some((s) => val(s, "name")?.toLowerCase() === "title");
    const level =
      Number.isInteger(outline) && outline >= 0 && outline < 3
        ? outline + 1
        : title
          ? 1
          : undefined;
    const alignment = wa(find("jc"), "val");
    const align =
      alignment === "left" || alignment === "center" || alignment === "right" ? alignment : null;
    const ind = find("ind");
    const indent = Math.max(
      0,
      Math.min(
        10,
        Number(wa(ind, "leftChars") ?? wa(ind, "startChars") ?? 0) / 100 ||
          Number(wa(ind, "left") ?? wa(ind, "start") ?? 0) / 240 ||
          0,
      ),
    );
    const number = (props: (Xml | undefined)[]) => {
      const nums = props.map((p) => child(p, "numPr"));
      const id = nums.map((n) => val(n, "numId")).find(Boolean);
      const level = Number(nums.map((n) => val(n, "ilvl")).find(Boolean) ?? 0);
      return id && id !== "0" && Number.isInteger(level) && level >= 0 && level < 9
        ? { id, level }
        : null;
    };
    const num = number(properties);
    function effective(rPr?: Xml): WordMark[] {
      const runStyles = chain(val(rPr, "rStyle"));
      const rules = [
        rPr,
        ...[...runStyles, ...inherited].map((s) => child(s, "rPr")),
        child(child(defaults, "rPrDefault"), "rPr"),
      ];
      return markTypes
        .filter((type) => on(rules.map((rule) => child(rule, marks[type])).find(Boolean)))
        .map((type) => ({ type }));
    }
    return { level, align, indent, num, styleNum: number(properties.slice(1)), effective };
  }
  const nums = optional("numbering");
  const abstracts = new Map(children(nums, "abstractNum").map((a) => [wa(a, "abstractNumId"), a]));
  const instances = new Map(children(nums, "num").map((n) => [wa(n, "numId"), n]));
  const numbering: WordNumbering = Object.create(null) as WordNumbering;
  function resolve(id: string, seen: Set<string>): WordNumbering[string] | undefined {
    if (Object.hasOwn(numbering, id)) return numbering[id];
    if (seen.has(id) || seen.size > 200) return;
    seen.add(id);
    const instance = instances.get(id);
    const group = val(instance, "abstractNumId");
    const definition = abstracts.get(group);
    if (!group || !definition) return;
    const link = val(definition, "numStyleLink") ?? val(definition, "styleLink");
    const linked = link
      ? chain(link)
          .map((s) => val(child(child(s, "pPr"), "numPr"), "numId"))
          .find(Boolean)
      : undefined;
    const base = linked ? resolve(linked, seen) : undefined;
    const list = levels(definition, base?.levels);
    for (const override of children(instance, "lvlOverride")) {
      const index = Number(wa(override, "ilvl"));
      if (!Number.isInteger(index) || index < 0 || index > 8) continue;
      const level = levels(override, list)[index];
      if (!level) continue;
      const start = val(override, "startOverride");
      list[index] = {
        ...level,
        ...(start !== undefined && { restart: true, start: Number(start) }),
      };
    }
    return (numbering[id] = { group: base?.group ?? group, levels: list });
  }
  for (const id of instances.keys()) if (id) resolve(id, new Set());
  return { paragraph, numbering };
}
