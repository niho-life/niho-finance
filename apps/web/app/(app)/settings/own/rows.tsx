import { OPERATION_GROUPS } from "@niho-finance/api";
import { USER_ROLE_LABELS } from "@niho-finance/db";
import type { Row } from "@/lib/own/approval";
import type { Manifest } from "@/lib/own/contract";
import { changeLabels } from "../integrations/change-labels";

const targets = { partner: "取引先", invoice: "請求書", payable: "支払予定", entry: "仕訳" };
const access = { ...USER_ROLE_LABELS, payroll: "給与を扱える人", change: "自動" };
const sections = { page: "画面", card: "カード", api: "API", change: "変化" };
const methods: Record<string, string> = {
  GET: "取得",
  POST: "登録",
  PUT: "更新",
  PATCH: "変更",
  DELETE: "削除",
};
const titles = new Map(
  OPERATION_GROUPS.flatMap((group) => group.operations.map((op) => [op.name, op.summary] as const)),
);

function title(manifest: Manifest, kind: Row[0], name: string) {
  if (kind === "page") return manifest.pages.find((page) => page.path === name)!.title;
  if (kind === "card")
    return (
      manifest.cards.find((card) => card.on === name)?.title ??
      targets[name as keyof typeof targets]
    );
  if (kind === "change") return changeLabels[name];
  const api = manifest.api.find((api) => api.method + " " + api.path === name)!;
  return (
    <>
      {api.title ?? api.path} <span className="text-muted">{methods[api.method]}</span>
    </>
  );
}
function permissionLabel(manifest: Manifest, permission: string) {
  if (!permission) return "";
  const [source, mode, target, key] = permission.split(":");
  const verb = mode === "read" ? "閲覧" : "記録";
  if (source === "own") {
    const table = target && manifest.tables[target];
    return (
      (table ? (table.title ?? "専用の表（" + target + "）") : "専用の表") +
      "の" +
      (mode === "read" ? "閲覧" : "閲覧・追加・変更・削除")
    );
  }
  if (source === "values") {
    const on = target as keyof typeof targets;
    const item = manifest.items[on]?.find((field) => field.key === key);
    return targets[on] + "の" + (item?.label ?? "追加項目") + "の" + verb;
  }
  return titles.get(permission);
}

export function ReviewRows({ manifest, rows }: { manifest: Manifest; rows: Row[] }) {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = JSON.stringify(row.slice(0, 3));
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return (
    <div className="space-y-5">
      {Object.entries(sections).map(([kind, label]) => {
        const entries = [...groups].filter(([, group]) => group[0]![0] === kind);
        if (!entries.length) return null;
        return (
          <section key={kind}>
            <h2 className="text-[15px] font-bold">{label}</h2>
            <ul className="divide-y divide-border">
              {entries.map(([key, group]) => {
                const [type, name, person] = group[0]!;
                return (
                  <li
                    key={key}
                    className="grid gap-1 py-3 text-sm [overflow-wrap:anywhere] sm:grid-cols-3"
                  >
                    <strong>{title(manifest, type, name)}</strong>
                    <span>{access[person]}</span>
                    <ul>
                      {group.map(
                        ([, , , permission]) =>
                          permission && (
                            <li key={permission}>{permissionLabel(manifest, permission)}</li>
                          ),
                      )}
                    </ul>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
