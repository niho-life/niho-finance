import { generateKeyPair, SignJWT, UnsecuredJWT, type JWTPayload } from "jose";
import { beforeAll, expect, it, vi } from "vitest";
import {
  ACCESS_ASSERTION_HEADER,
  validAccessTeam,
  validAccessAudience,
  verifyAccessUser,
  verifyAccessService,
} from "../src/access";

const team = "example-team";
const audience = "a".repeat(64);
const apiAudience = "b".repeat(64);
const now = Math.floor(Date.now() / 1000);
const claims = {
  iss: "https://example-team.cloudflareaccess.com",
  aud: [audience],
  type: "app",
  iat: now - 10,
  exp: now + 600,
  nbf: now - 10,
  sub: "user",
  email: "Owner@Example.com",
};
const service = {
  ...claims,
  aud: apiAudience,
  common_name: "service",
  email: undefined,
  nbf: undefined,
};
let pair: Awaited<ReturnType<typeof generateKeyPair>>;
beforeAll(async () => {
  pair = await generateKeyPair("RS256");
});
const getKey = () => pair.publicKey;
const screen = (headers: Headers) => verifyAccessUser(headers, { team, audience, getKey });
const api = (headers: Headers) =>
  verifyAccessService(headers, { team, audience: apiAudience, getKey });
const headers = (token: string) => new Headers({ [ACCESS_ASSERTION_HEADER]: token });
const signed = async (payload: JWTPayload, key = pair.privateKey) =>
  headers(await new SignJWT(payload).setProtectedHeader({ alg: "RS256" }).sign(key));

it("チーム名と AUD の境界を確かめる", () => {
  for (const value of ["a", "0", team, "a".repeat(63)]) expect(validAccessTeam(value)).toBe(true);
  for (const value of ["", "-team", "team-", "Team", "a.b", "a".repeat(64)])
    expect(validAccessTeam(value)).toBe(false);
  expect(validAccessAudience("Z9".repeat(32))).toBe(true);
  for (const value of ["a".repeat(63), "a".repeat(65), "-".repeat(64)])
    expect(validAccessAudience(value)).toBe(false);
});

it("画面と機械に別の署名を要求する", async () => {
  const user = await signed(claims);
  const machine = await signed(service);
  await expect(screen(user)).resolves.toBe("owner@example.com");
  await expect(api(machine)).resolves.toBeUndefined();
  await expect(api(user)).rejects.toThrow();
  await expect(screen(machine)).rejects.toThrow();
  await expect(screen(await signed({ ...service, aud: audience, nbf: now }))).rejects.toThrow();
  await expect(api(await signed({ ...service, email: claims.email }))).rejects.toThrow();
  await expect(api(await signed({ ...service, common_name: " " }))).rejects.toThrow();
  await expect(api(await signed({ ...service, nbf: now + 90 }))).rejects.toThrow();
});

it("時刻のずれは 30 秒まで", async () => {
  await expect(screen(await signed({ ...claims, nbf: now + 20 }))).resolves.toBe(
    "owner@example.com",
  );
  await expect(screen(await signed({ ...claims, exp: now - 20 }))).resolves.toBe(
    "owner@example.com",
  );
});

it("発行元・宛先・時刻・種類・本人の違いを断る", async () => {
  for (const change of [
    { iss: "https://other-team.cloudflareaccess.com" },
    { aud: "c".repeat(64) },
    { exp: now - 90 },
    { nbf: now + 90 },
    { iat: now + 90 },
    { type: "org" },
    { sub: undefined },
    { sub: " " },
    { email: undefined },
    { email: " " },
    { exp: undefined },
    { iat: undefined },
    { nbf: undefined },
  ]) {
    await expect(
      screen(await signed({ ...claims, ...change })),
      JSON.stringify(change),
    ).rejects.toThrow();
  }
  for (const change of [
    { type: "org" },
    { exp: undefined },
    { iat: undefined },
    { common_name: undefined },
  ])
    await expect(api(await signed({ ...service, ...change }))).rejects.toThrow();
});

it("別の鍵、HS256、none、鍵を取れない要求を断る", async () => {
  const other = await generateKeyPair("RS256");
  await expect(screen(await signed(claims, other.privateKey))).rejects.toThrow();
  const hs = await new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .sign(new Uint8Array(32));
  await expect(screen(headers(hs))).rejects.toThrow();
  await expect(screen(headers(new UnsecuredJWT(claims).encode()))).rejects.toThrow();
  const key = vi.fn().mockRejectedValue(new Error("unavailable"));
  await expect(
    verifyAccessUser(await signed(claims), { team, audience, getKey: key }),
  ).rejects.toThrow();
});

it("メールの見出しとクッキーは使わない", async () => {
  for (const input of [
    new Headers(),
    new Headers({ "Cf-Access-Authenticated-User-Email": claims.email }),
    new Headers({
      cookie: "CF_Authorization=" + (await signed(claims)).get(ACCESS_ASSERTION_HEADER),
    }),
  ]) {
    await expect(screen(input)).rejects.toThrow();
    await expect(api(input)).rejects.toThrow();
  }
});
