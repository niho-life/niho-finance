import { appEnv } from "@/lib/env";
import { signInMethods } from "@/lib/sign-in/config";
import { readTicketForm, verifyTicket } from "@/lib/sign-in/handoff";
import { failure, signIn } from "@/lib/sign-in/session";

export function GET() {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}

export async function POST(request: Request) {
  const config = signInMethods(appEnv());
  if (config.kind !== "session" || !config.handoff) return new Response(null, { status: 404 });
  try {
    const form = await readTicketForm(request);
    if (!form) return failure(config, "invalid");
    const identity = await verifyTicket(form.ticket, config.handoff.secret, config.origin);
    if (typeof identity === "string") return failure(config, identity);
    return await signIn(config, identity, form.next);
  } catch {
    return failure(config, "invalid");
  }
}
