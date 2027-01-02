import { readBackupStatus } from "@/lib/backup/status";
import { DailyBackups } from "./_components/daily-backups";
import { features } from "@/features";
import { backupDenial } from "@/lib/backup/access";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
export const metadata = { title: "書き出しとバックアップ" };
export default async function ExportSettingsPage(props: PageProps<"/settings/export">) {
  const Settings = features.find((feature) => feature.ExportSettings)?.ExportSettings;
  if (Settings) return <Settings {...props} />;
  const status = await readBackupStatus();
  const denial = await backupDenial();
  return (
    <>
      <PageHeader title="書き出しとバックアップ" back={{ href: "/settings", label: "設定" }} />
      <section className="border-t border-border pt-5 pb-7">
        <h2 className="text-[15px] font-extrabold">
          バックアップ <span className="ml-2 text-[13px] font-normal text-muted">JSON</span>
        </h2>
        <div className="mt-3">
          {denial ? (
            <p>{denial}</p>
          ) : (
            <form method="get" action="/settings/export/download">
              <input type="hidden" name="kind" value="backup" />
              <Button type="submit" variant="primary">
                今すぐ書き出す
              </Button>
            </form>
          )}
        </div>
        <DailyBackups status={status} />
      </section>
    </>
  );
}
