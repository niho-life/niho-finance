import type { readBackupStatus } from "@/lib/backup/status";
import { formatDateTime } from "@/lib/format";

const reasons = {
  settings: "設定を確認してください",
  denied: "書き込み権限がありません",
  unreachable: "置き場に接続できません",
  backup: "控えを読み取れません",
};

type Status = Awaited<ReturnType<typeof readBackupStatus>>;
function lastTime(status: { lastAt: string | null } | "invalid" | null) {
  if (status === "invalid") return "確認できない";
  return status?.lastAt ? formatDateTime(status.lastAt) : "まだありません";
}

export function DailyBackups({ status }: { status: Status }) {
  if (!status) return null;
  const { inside, outside } = status;
  const details = outside === "invalid" ? null : outside;
  return (
    <section className="border-t border-border pt-5 pb-7">
      <h2 className="text-[15px] font-extrabold">毎日の控え</h2>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-5 gap-y-2">
        <dt>サーバーの中</dt>
        <dd>{lastTime(inside)}</dd>
        <dt>サーバーの外</dt>
        <dd>
          {outside ? lastTime(outside) : "未設定"}
          {details?.failure && <p>送信に失敗しました。{reasons[details.failure]}</p>}
          {details && !details.protected && <p>このサーバーから消すか差し替えられる設定です</p>}
          {details && !details.keyConfirmed && <p>復元の鍵が未確認です</p>}
          {details?.keyConfirmed && details.keyOnServer && <p>復元の鍵がサーバーに残っています</p>}
        </dd>
      </dl>
    </section>
  );
}
