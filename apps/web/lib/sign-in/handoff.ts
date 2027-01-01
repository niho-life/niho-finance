import { errors, jwtVerify } from "jose";
import { signInEmailClaim } from "./session";

export async function verifyTicket(
  ticket: string,
  secret: string,
  origin: string,
  now = new Date(),
) {
  try {
    const { payload } = await jwtVerify(ticket, new TextEncoder().encode(secret), {
      algorithms: ["HS256"],
      audience: origin,
      requiredClaims: ["iat", "exp", "jti", "email"],
      clockTolerance: 5,
      currentDate: now,
    });
    const { exp, iat, jti, aud } = payload;
    if (
      aud !== origin ||
      exp === undefined ||
      iat === undefined ||
      exp <= iat ||
      exp - iat > 60 ||
      iat > now.getTime() / 1000 + 5 ||
      typeof jti !== "string" ||
      Array.from(jti).length < 16
    ) {
      return "invalid";
    }
    return { method: "handoff", email: signInEmailClaim(payload.email), jti } as const;
  } catch (error) {
    return error instanceof errors.JWTExpired ? "expired" : "invalid";
  }
}

export async function readTicketForm(request: Request) {
  const limit = 8192;
  const contentType = request.headers.get("content-type") ?? "";
  if (
    !request.body ||
    Number(request.headers.get("content-length")) > limit ||
    !/^(application\/x-www-form-urlencoded|multipart\/form-data)(?:;|$)/iu.test(contentType)
  )
    return;
  const reader = request.body.getReader();
  const body = new Uint8Array(limit);
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (size + value.length > limit) {
      await reader.cancel();
      return;
    }
    body.set(value, size);
    size += value.length;
  }
  const form = await new Response(body.subarray(0, size), {
    headers: { "content-type": contentType },
  }).formData();
  const ticket = form.get("ticket");
  if (
    typeof ticket !== "string" ||
    form.getAll("ticket").length !== 1 ||
    form.getAll("next").length > 1
  )
    return;
  return { ticket, next: form.get("next") };
}
