import { describe, expect, it } from "vitest";
import { authenticatedFrom } from "../../../../ops/evidence-mail/policy";

const authentication = (value: string) => ({ key: "authentication-results", value });

describe("receipt email authentication", () => {
  it("accepts the receiving MX result with comments and quoted properties", () => {
    expect(
      authenticatedFrom([
        authentication(
          'mx.cloudflare.net; dkim=pass header.d=example.org; spf=pass (forwarder (aligned)); smtp.mailfrom="return@example.org"; dmarc=pass header.from=example.org',
        ),
      ]),
    ).toBe(true);
  });

  it("ignores semicolons and DMARC text inside quoted properties or comments", () => {
    expect(
      authenticatedFrom([
        authentication(
          'mx.cloudflare.net; spf=pass reason="reported; dmarc=pass"; dmarc=fail (received; dmarc=pass)',
        ),
      ]),
    ).toBe(false);
  });

  it("reads only the first authentication-results header", () => {
    expect(
      authenticatedFrom([
        authentication("mx.cloudflare.net; dmarc=fail"),
        authentication("mx.cloudflare.net; dmarc=pass"),
      ]),
    ).toBe(false);
  });

  it("rejects ambiguous results and malformed headers", () => {
    for (const value of [
      "external.example.org; dmarc=pass",
      "mx.cloudflare.net; dmarc=fail; dmarc=pass",
      'mx.cloudflare.net; dmarc=pass reason="unclosed',
      "mx.cloudflare.net; dmarc=pass (unclosed",
    ]) {
      expect(authenticatedFrom([authentication(value)])).toBe(false);
    }
  });
});
