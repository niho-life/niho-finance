/**
 * Fictional timestamp certificates: a test authority of its own (keys made for each run, never
 * committed) and PDFs signed like the service's: the photo embedded, one RFC 3161 document
 * timestamp over the whole file. Needs `openssl`.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PDFDocument, PDFHexString, PDFName } from "pdf-lib";
import type { TimestampTrust } from "@/lib/timestamp/anchors";

const ROOM = 16_000;
const NUMBER = 9_999_999_999;

export function createTestAuthority(organization = "Example TSA") {
  const folder = mkdtempSync(path.join(os.tmpdir(), "niho-finance-test-tsa-"));
  const file = (name: string) => path.join(folder, name);
  const openssl = (...args: string[]) => {
    execFileSync("openssl", args, { cwd: folder, stdio: "pipe" });
  };
  const request = (name: string, subject: string) =>
    openssl(
      ...["req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", subject],
      ...["-keyout", `${name}.key`, "-out", `${name}.csr`],
    );
  const issue = (name: string, by: string, extensions: string) => {
    writeFileSync(file(`${name}.ext`), extensions);
    openssl(
      ...["x509", "-req", "-days", "30", "-in", `${name}.csr`, "-out", `${name}.pem`],
      ...["-CA", `${by}.pem`, "-CAkey", `${by}.key`, "-CAcreateserial"],
      ...["-extfile", `${name}.ext`],
    );
  };
  openssl(
    ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "30"],
    ...["-subj", "/C=JP/O=Example Trust/CN=Example Root", "-keyout", "root.key", "-out"],
    ...["root.pem", "-addext", "keyUsage=critical,keyCertSign,cRLSign"],
  );
  request("issuer", "/C=JP/O=Example Trust/CN=Example TimeStamping CA");
  issue(
    "issuer",
    "root",
    "basicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign\n",
  );
  request("tsa", `/C=JP/O=${organization}/CN=Example TSU`);
  issue(
    "tsa",
    "issuer",
    "keyUsage=critical,digitalSignature\nextendedKeyUsage=critical,timeStamping\n",
  );
  writeFileSync(
    file("tsa.cnf"),
    `[tsa]
default_tsa = test
[test]
serial = ./serial
signer_cert = ./tsa.pem
signer_key = ./tsa.key
signer_digest = sha256
default_policy = 1.2.3.4.1
digests = sha512
`,
  );
  writeFileSync(file("serial"), "01\n");

  const trust: TimestampTrust = {
    root: readFileSync(file("root.pem"), "utf8"),
    issuer: readFileSync(file("issuer.pem"), "utf8"),
    subjects: [["O=Example TSA"]],
  };

  // Like the service's token, it carries the signer's certificate only: the rest of the chain has
  // to come from the anchors. OpenSSL 3.0 (CI and production) is stricter about this than 4.x.
  function token(signed: Uint8Array): Buffer {
    writeFileSync(file("signed.bin"), signed);
    openssl("ts", "-query", "-data", "signed.bin", "-sha512", "-cert", "-out", "request.tsq");
    openssl(
      ...["ts", "-reply", "-config", "tsa.cnf", "-queryfile", "request.tsq"],
      ...["-token_out", "-out", "token.der"],
    );
    return readFileSync(file("token.der"));
  }

  /** A certificate PDF of `photo`. */
  async function certificate(photo: Uint8Array): Promise<Buffer> {
    const document = await PDFDocument.create();
    document.addPage([200, 200]);
    await document.attach(photo, "receipt.jpg", { mimeType: "image/jpeg" });
    const signature = document.context.obj({
      Type: "DocTimeStamp",
      Filter: "Adobe.PPKLite",
      SubFilter: "ETSI.RFC3161",
      ByteRange: [0, NUMBER, NUMBER, NUMBER],
    });
    signature.set(PDFName.of("Contents"), PDFHexString.of("0".repeat(ROOM)));
    document.context.register(signature);
    const pdf = Buffer.from(await document.save({ useObjectStreams: false }));

    const start = pdf.indexOf(`<${"0".repeat(64)}`);
    const end = start + ROOM + 2;
    const placeholder = `[ 0 ${NUMBER} ${NUMBER} ${NUMBER} ]`;
    const at = pdf.indexOf(placeholder);
    if (start < 0 || at < 0) throw new Error("the signature placeholder was not found");
    const range = `[ 0 ${start} ${end} ${pdf.length - end} ]`.padEnd(placeholder.length, " ");
    pdf.write(range, at, "latin1");
    const stamp = token(Buffer.concat([pdf.subarray(0, start), pdf.subarray(end)]));
    pdf.write(stamp.toString("hex").padEnd(ROOM, "0"), start + 1, "latin1");
    return pdf;
  }

  return { trust, certificate, close: () => rmSync(folder, { recursive: true, force: true }) };
}
