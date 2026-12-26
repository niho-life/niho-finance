import { createHash, X509Certificate } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TIMESTAMP_TRUST } from "@/lib/timestamp/anchors";
import { hasDocumentTimestamp, verifyTimestampCertificate } from "@/lib/timestamp/verify";
import { createTestAuthority } from "./support/timestamp-fixture";

const PHOTO = new TextEncoder().encode("a fictional receipt photo");
const PHOTO_SHA256 = createHash("sha256").update(PHOTO).digest("hex");

let authority: ReturnType<typeof createTestAuthority>;
let pdf: Buffer;

beforeAll(async () => {
  authority = createTestAuthority();
  pdf = await authority.certificate(PHOTO);
}, 60_000);
afterAll(() => authority.close());

const verify = (bytes: Uint8Array, sha256 = PHOTO_SHA256, trust = [authority.trust]) =>
  verifyTimestampCertificate(bytes, sha256, trust);
const problem = async (result: ReturnType<typeof verify>) => {
  const answer = await result;
  return answer.verified ? "verified" : answer.problem;
};

describe("タイムスタンプの検証", () => {
  it("accepts a certificate of the photo from the trusted authority", async () => {
    const before = Date.now();
    const result = await verify(pdf);
    expect(result).toMatchObject({ verified: true, authority: "Example TSA" });
    if (!result.verified) return;
    expect(Math.abs(result.stampedAt.getTime() - before)).toBeLessThan(120_000);
    expect(result.expiresAt.getTime()).toBeGreaterThan(before);
  });

  it("refuses a change to the stamped bytes", async () => {
    const changed = Buffer.from(pdf);
    const at = changed.indexOf("%PDF-") + 5;
    changed[at] = changed[at] === 0x31 ? 0x32 : 0x31;
    expect(await problem(verify(changed))).toBe("タイムスタンプの対象とファイルが一致しません");
  });

  it("refuses bytes added after the stamp", async () => {
    const appended = Buffer.concat([pdf, Buffer.from("\n% added later\n")]);
    expect(await problem(verify(appended))).toBe(
      "タイムスタンプがファイル全体を対象にしていません",
    );
  });

  it("refuses a certificate of another file", async () => {
    expect(await problem(verify(pdf, "0".repeat(64)))).toBe(
      "証明書の中のファイルが証憑の写真と一致しません",
    );
  });

  it("refuses an authority it does not trust, and the real one's list", async () => {
    const other = createTestAuthority();
    try {
      for (const trust of [[other.trust], [...TIMESTAMP_TRUST]]) {
        expect(await problem(verify(pdf, PHOTO_SHA256, trust))).toBe(
          "署名と認証局の連なりを確認できません",
        );
      }
    } finally {
      other.close();
    }
  }, 60_000);

  it("refuses a signer that is not the accredited service", async () => {
    const trust = [{ ...authority.trust, subjects: [["O=Another Service"]] }];
    expect(await problem(verify(pdf, PHOTO_SHA256, trust))).toBe(
      "認定事業者のタイムスタンプとして確認できません",
    );
  });

  it("refuses a PDF without a document timestamp", async () => {
    const plain = await PDFDocument.create();
    plain.addPage();
    const bytes = await plain.save();
    expect(hasDocumentTimestamp(bytes)).toBe(false);
    expect(hasDocumentTimestamp(pdf)).toBe(true);
    expect(await problem(verify(bytes))).toBe("文書タイムスタンプが 1 つだけの PDF ではありません");
  });

  it("keeps the published certificates of the accredited authority", () => {
    const fingerprint = (pem: string) =>
      createHash("sha256").update(new X509Certificate(pem).raw).digest("hex").toUpperCase();
    expect(
      TIMESTAMP_TRUST.map(({ root, issuer }) => [fingerprint(root), fingerprint(issuer)]),
    ).toEqual([
      [
        "24A55C2AB051442D0617766541239A4AD032D7C55175AA34FFDE2FBC4F5C5294",
        "0E984339724A267C2A3DC4FCC8D020B3B4BA329A0AD7E390CFBF76E88823E11B",
      ],
    ]);
  });
});
