import { createHmac, randomUUID } from "node:crypto";

const secret = process.env.NIHO_FINANCE_HANDOFF_SECRET;
const origin = new URL(process.env.NIHO_FINANCE_APP_URL).origin;
const email = process.env.SIGNED_IN_EMAIL;
if (!secret || !email || !origin.startsWith("https://")) throw new Error("Check sign-in settings");

const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const iat = Math.floor(Date.now() / 1000);
const header = encode({ alg: "HS256", typ: "JWT" });
const payload = encode({ email, aud: origin, iat, exp: iat + 60, jti: randomUUID() });
const input = header + "." + payload;
const ticket = input + "." + createHmac("sha256", secret).update(input).digest("base64url");

process.stdout.write(
  '<form method="post" target="finance" action="' + origin + '/sign-in/handoff">' +
    '<input type="hidden" name="ticket" value="' + ticket + '">' +
    '<button type="submit">ログイン</button></form>',
);
