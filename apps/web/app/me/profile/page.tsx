import { features } from "@/features";
import { selfServiceIdentity } from "@/lib/authz";
import { SelfServiceHeader } from "@/app/me/header";
export default async function SelfServiceProfile() {
  const Profile = features.find((feature) => feature.Profile)?.Profile;
  const CalendarSettings = features.find((feature) => feature.CalendarSettings)?.CalendarSettings;
  if (Profile)
    return (
      <>
        <Profile Header={SelfServiceHeader} />
        {CalendarSettings && <CalendarSettings />}
      </>
    );
  const user = await selfServiceIdentity();
  return (
    <>
      <SelfServiceHeader title="登録情報" />
      <dl className="max-w-xl divide-y divide-border border-y border-border text-sm">
        <div className="grid grid-cols-[6em_minmax(0,1fr)] py-3">
          <dt className="text-muted">名前</dt>
          <dd className="break-words">{user.name ?? "未設定"}</dd>
        </div>
      </dl>
      {CalendarSettings && <CalendarSettings />}
    </>
  );
}
