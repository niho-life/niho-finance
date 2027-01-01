export const handoverBack = { href: "/settings/handover", label: "引き継ぎ" };

export function assetReturn(from: unknown) {
  const handover = from === "handover";
  return {
    handover,
    suffix: handover ? "?from=handover" : "",
    back: handover ? handoverBack : { href: "/closing/assets", label: "固定資産台帳" },
  };
}
