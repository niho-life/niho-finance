import { createHash } from "node:crypto";
import { describe, it, expect, vi, afterEach } from "vitest";
import { AI_CLIENTS, checkAiQuery, aiUnavailable, matchesPkce } from "../src";

const issuer = "https://api.example.invalid";
const verifier = "a".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const client = AI_CLIENTS[0];
const query = {
  client_id: client.client_id,
  redirect_uri: client.redirect_uri,
  response_type: "code",
  code_challenge: challenge,
  code_challenge_method: "S256",
  state: "example",
  scope: "read",
  resource: issuer + "/mcp",
};
afterEach(() => vi.unstubAllEnvs());
describe("AI の許可", () => {
  it("S256 と検証値の長さを確かめる", () => {
    expect(matchesPkce(verifier, challenge)).toBe(true);
    for (const input of [verifier + "a", "a".repeat(42), "a".repeat(129), "="])
      expect(matchesPkce(input, challenge)).toBe(false);
    expect(matchesPkce(verifier, "a")).toBe(false);
  });
  it("戻り先の表記違いを拒み、転送しない", () => {
    for (const redirect_uri of [
      client.redirect_uri + "/",
      client.redirect_uri.toUpperCase(),
      client.redirect_uri + "?a=b",
      "http://localhost/",
    ]) {
      expect(checkAiQuery({ ...query, redirect_uri }, issuer)).not.toHaveProperty("url");
    }
    for (const client_id of ["invalid", [client.client_id, client.client_id]])
      expect(checkAiQuery({ ...query, client_id }, issuer)).not.toHaveProperty("url");
  });
  it("同じ項目、期限の長い state、違う resource を拒む", () => {
    expect(checkAiQuery(query, issuer).client).toEqual(client);
    for (const change of [
      { state: "x".repeat(1001) },
      { scope: ["read", "read"] },
      { code_challenge_method: "plain" },
      { resource: issuer },
      { code_challenge: "a" },
    ]) {
      const result = checkAiQuery({ ...query, ...change }, issuer);
      expect(result.client).toBeUndefined();
      if (!result.client) expect(new URL(result.url!).searchParams.get("iss")).toBe(issuer);
    }
  });
  it("未配備と Access では使えない", () => {
    expect(aiUnavailable("")).toContain("配備");
    vi.stubEnv("NIHO_FINANCE_ACCESS_TEAM", "example");
    expect(aiUnavailable(issuer)).toContain("Cloudflare");
  });
});
