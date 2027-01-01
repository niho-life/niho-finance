export function checkContract(manifest: unknown) {
  const required = 1;
  const current =
    manifest && typeof manifest === "object" && "contract" in manifest
      ? manifest.contract
      : undefined;
  if (current !== required) {
    throw new Error(
      `own contract ${Number.isSafeInteger(current) ? String(current) : "不明"} / 必要な番号 ${required}。対応する本体と会社専用の部分をそろえてください`,
    );
  }
}
