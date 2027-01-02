import type { Metadata } from "next";
import { SignInFrame } from "@/components/app-shell/sign-in-frame";
import { ButtonLink } from "@/components/ui/button";
import { requirePageRole } from "@/lib/authz";
import { loadBranding } from "@/lib/branding";
import { ConsentForm } from "./consent-form";
import { readAiRequest } from "./request";

export const metadata: Metadata = { title: "AI との接続" };

/** The consent of the OAuth flow (45-ai §2, §4): outside the app frame, and a GET changes nothing. */
export default async function ConnectAiPage({ searchParams }: PageProps<"/connect/ai">) {
  await requirePageRole("ai");
  const [branding, request] = await Promise.all([
    loadBranding(),
    readAiRequest(await searchParams),
  ]);
  if ("error" in request)
    return (
      <SignInFrame branding={branding} title="接続できません">
        <p className="text-sm">{request.error}</p>
        <div>
          <ButtonLink href="/me/profile" variant="primary">
            登録情報へ
          </ButtonLink>
        </div>
      </SignInFrame>
    );
  return (
    <SignInFrame branding={branding} title={`${request.client.name} に、記録の閲覧を許可しますか`}>
      <ConsentForm
        client={request.client.name}
        host={request.host}
        areas={request.areas}
        bound={request.bound}
      />
    </SignInFrame>
  );
}
