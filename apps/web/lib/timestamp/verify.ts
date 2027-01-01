/**
 * Verifies a timestamp certificate (13-documents §4.3) without any network access: a PDF with one
 * document timestamp (RFC 3161) over the whole file, which carries the photo it stamped. The
 * signature and the chain are checked by OpenSSL; what OpenSSL does not check (which bytes were
 * stamped, which authority signed, when) is checked here. Revocation (CRL / OCSP) is not checked.
 */
import { execFile } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { TimestampResult } from "@niho-finance/db";
import { withDocumentPdf } from "@/lib/documents/thumbnail";
import { sha256Hex } from "@niho-finance/storage/save";
import { TIMESTAMP_TRUST, type TimestampTrust } from "./anchors";

const run = promisify(execFile);

/** `openssl cms` exit codes that mean "this token does not verify" (not "OpenSSL did not run"). */
const REFUSED_EXITS: ReadonlySet<unknown> = new Set([2, 3, 4]);

const HASHES: Readonly<Record<string, string>> = {
  "608648016503040201": "sha256",
  "608648016503040202": "sha384",
  "608648016503040203": "sha512",
};

/** The message is shown to the person. */
class Refused extends Error {}

/** Whether the file is a PDF with a document timestamp at all. */
export function hasDocumentTimestamp(bytes: Uint8Array): boolean {
  const data = Buffer.from(bytes);
  return data.subarray(0, 5).toString("latin1") === "%PDF-" && data.includes("/ETSI.RFC3161");
}

/** The SHA-256 of every file that the PDF carries. */
export async function readEmbeddedHashes(pdf: Uint8Array): Promise<string[]> {
  return withDocumentPdf(pdf, async (document) => {
    const hashes: string[] = [];
    for (const [id, attachment] of (await document.getAttachments()) ?? []) {
      const content = attachment.content ?? (await document.getAttachmentContent(id));
      if (content) hashes.push(sha256Hex(content));
    }
    return hashes;
  });
}

interface Der {
  tag: number;
  content: Buffer;
  end: number;
}

function readDer(data: Buffer, offset = 0): Der {
  const tag = data[offset];
  let length = data[offset + 1];
  let start = offset + 2;
  if (tag === undefined || length === undefined) throw new Refused("タイムスタンプを読めません");
  if (length & 0x80) {
    const size = length & 0x7f;
    if (size < 1 || size > 4 || start + size > data.length) {
      throw new Refused("タイムスタンプを読めません");
    }
    length = data.readUIntBE(start, size);
    start += size;
  }
  if (start + length > data.length) throw new Refused("タイムスタンプを読めません");
  return { tag, content: data.subarray(start, start + length), end: start + length };
}

function readDerList(data: Buffer): Der[] {
  const items: Der[] = [];
  for (let offset = 0; offset < data.length;) {
    const item = readDer(data, offset);
    items.push(item);
    offset = item.end;
  }
  return items;
}

/** The stamped bytes and the token: the whole file but the hex string that holds the token. */
function splitSignedPdf(pdf: Buffer): { signed: Buffer; token: Buffer } {
  const text = pdf.toString("latin1");
  const ranges = [...text.matchAll(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g)];
  if (ranges.length !== 1 || !hasDocumentTimestamp(pdf)) {
    throw new Refused("文書タイムスタンプが 1 つだけの PDF ではありません");
  }
  const [first = -1, before = -1, after = -1, rest = -1] = ranges[0]!.slice(1).map(Number);
  const gap = text.slice(before, after);
  if (
    first !== 0 ||
    before <= 0 ||
    after <= before ||
    after + rest !== pdf.length ||
    !/^<(?:[0-9A-Fa-f]{2})+>$/.test(gap)
  ) {
    throw new Refused("タイムスタンプがファイル全体を対象にしていません");
  }
  const contents = Buffer.from(gap.slice(1, -1), "hex");
  return {
    signed: Buffer.concat([pdf.subarray(0, before), pdf.subarray(after)]),
    // The hex string is padded with zeros after the token.
    token: contents.subarray(0, readDer(contents).end),
  };
}

/** The message imprint and the time of a `TSTInfo` (RFC 3161 §2.4.2). */
function parseTstInfo(data: Buffer) {
  const [, , imprint, , time] = readDerList(readDer(data).content);
  const [algorithm, hashed] = imprint ? readDerList(imprint.content) : [];
  const oid = algorithm ? readDer(algorithm.content).content.toString("hex") : "";
  const parts =
    time?.tag === 0x18
      ? /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(?:\.\d+)?Z$/.exec(time.content.toString("latin1"))
      : null;
  const hash = HASHES[oid];
  if (!hash || !hashed || !parts) throw new Refused("タイムスタンプの内容を読めません");
  const [, year, month, day, hour, minute, second] = parts.map(Number);
  return {
    hash,
    imprint: hashed.content,
    time: new Date(Date.UTC(year!, month! - 1, day, hour, minute, second)),
  };
}

/** Runs OpenSSL on the token; `null` when it does not verify against this authority. */
async function verifyToken(token: Buffer, trust: TimestampTrust) {
  const folder = await mkdtemp(path.join(os.tmpdir(), "niho-finance-tsa-"));
  const file = (name: string) => path.join(folder, name);
  try {
    await Promise.all([
      writeFile(file("token.der"), token),
      // Both in one file: the token carries the signer's certificate only, and OpenSSL 3.0 (the
      // production image) does not build the chain from `-certfile`.
      writeFile(file("anchors.pem"), `${trust.root.trim()}\n${trust.issuer.trim()}\n`),
    ]);
    try {
      await run("openssl", [
        ...["cms", "-verify", "-binary", "-inform", "DER", "-in", file("token.der")],
        // Only the authority named here is trusted, never the system's store.
        ...["-CAfile", file("anchors.pem"), "-no-CApath", "-no-CAstore"],
        ...["-purpose", "timestampsign"],
        // Validity is judged at the time of the stamp, below.
        "-no_check_time",
        ...["-signer", file("signer.pem"), "-out", file("tstinfo.der")],
      ]);
    } catch (error) {
      if (REFUSED_EXITS.has((error as { code?: unknown }).code)) return null;
      throw error;
    }
    const [signer, info] = await Promise.all([
      readFile(file("signer.pem"), "utf8"),
      readFile(file("tstinfo.der")),
    ]);
    return { signer: new X509Certificate(signer), info };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

const validAt = (certificate: X509Certificate, time: Date) =>
  new Date(certificate.validFrom) <= time && time <= new Date(certificate.validTo);

async function verifyStamp(pdf: Buffer, trusted: readonly TimestampTrust[]) {
  const { signed, token } = splitSignedPdf(pdf);
  for (const trust of trusted) {
    const result = await verifyToken(token, trust);
    if (!result) continue;
    const { signer } = result;
    const issuer = new X509Certificate(trust.issuer);
    // OpenSSL may also build the chain from certificates inside the token: the issuer is fixed.
    if (!signer.checkIssued(issuer) || !signer.verify(issuer.publicKey)) continue;
    const { hash, imprint, time } = parseTstInfo(result.info);
    if (!createHash(hash).update(signed).digest().equals(imprint)) {
      throw new Refused("タイムスタンプの対象とファイルが一致しません");
    }
    const names = signer.subject.split("\n");
    if (!trust.subjects.some((required) => required.every((name) => names.includes(name)))) {
      throw new Refused("認定事業者のタイムスタンプとして確認できません");
    }
    const chain = [signer, issuer, new X509Certificate(trust.root)];
    if (!chain.every((certificate) => validAt(certificate, time))) {
      throw new Refused("タイムスタンプを付けた時点で証明書の期限が切れています");
    }
    return {
      stampedAt: time,
      authority: names.find((name) => name.startsWith("O="))?.slice(2) ?? names.join(" "),
      expiresAt: new Date(signer.validTo),
    };
  }
  throw new Refused("署名と認証局の連なりを確認できません");
}

/**
 * Whether `pdf` proves a timestamp of the file with this SHA-256. A certificate that does not is an
 * answer, not an error; errors are only what stopped the check itself (OpenSSL, the disk).
 */
export async function verifyTimestampCertificate(
  pdf: Uint8Array,
  fileSha256: string,
  trusted: readonly TimestampTrust[] = TIMESTAMP_TRUST,
): Promise<TimestampResult> {
  try {
    const stamp = await verifyStamp(Buffer.from(pdf), trusted);
    if (!(await readEmbeddedHashes(pdf)).includes(fileSha256)) {
      throw new Refused("証明書の中のファイルが証憑の写真と一致しません");
    }
    return { verified: true, ...stamp };
  } catch (error) {
    if (error instanceof Refused) return { verified: false, problem: error.message };
    throw error;
  }
}
