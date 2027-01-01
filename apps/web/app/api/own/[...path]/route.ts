import own from "@/.own/server";
import { authorizeRoute } from "@/lib/authz";
import { handleOwn } from "@/lib/own/handler";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const denied = await authorizeRoute("signedIn", { json: true, registerFirstOwner: false });
  if (denied) return denied;
  return handleOwn(request, own.api);
}
export async function POST(request: Request) {
  const denied = await authorizeRoute("signedIn", { json: true, registerFirstOwner: false });
  if (denied) return denied;
  return handleOwn(request, own.api);
}
export async function PUT(request: Request) {
  const denied = await authorizeRoute("signedIn", { json: true, registerFirstOwner: false });
  if (denied) return denied;
  return handleOwn(request, own.api);
}
export async function PATCH(request: Request) {
  const denied = await authorizeRoute("signedIn", { json: true, registerFirstOwner: false });
  if (denied) return denied;
  return handleOwn(request, own.api);
}
export async function DELETE(request: Request) {
  const denied = await authorizeRoute("signedIn", { json: true, registerFirstOwner: false });
  if (denied) return denied;
  return handleOwn(request, own.api);
}
export async function HEAD(request: Request) {
  const denied = await authorizeRoute("signedIn", { json: true, registerFirstOwner: false });
  if (denied) return denied;
  return handleOwn(request, own.api);
}
export async function OPTIONS(request: Request) {
  const denied = await authorizeRoute("signedIn", { json: true, registerFirstOwner: false });
  if (denied) return denied;
  return handleOwn(request, own.api);
}
