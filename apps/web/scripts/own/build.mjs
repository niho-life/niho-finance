import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import { renderView } from "./view.mjs";
import { sourceHash } from "./source.mjs";
import { finance, validateManifest } from "../../lib/own/contract.ts";

const web = resolve(import.meta.dirname, "../..");
const lib = join(web, "lib/own");
const options = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  legalComments: "none",
  logLevel: "silent",
  write: false,
  absWorkingDir: web,
  nodePaths: [resolve(web, "../../node_modules")],
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
};
export function buildBox(file) {
  const box = buildSync({ ...options, entryPoints: [join(lib, "box.ts")] });
  writeFileSync(file, box.outputFiles[0].contents);
}
export async function build(dir, output) {
  const sourceSha256 = sourceHash(dir);
  const info = finance.safeParse(JSON.parse(readFileSync(join(dir, "finance.json"), "utf8")));
  if (!info.success) throw new Error("own: finance.json の番号は 2 が必要です");
  if (existsSync(join(dir, "migrations"))) throw new Error("own: use tables");
  const server = buildSync({
    ...options,
    metafile: true,
    banner: {
      js:
        options.banner.js +
        " for (const name of Object.keys(process.env)) delete process.env[name];",
    },
    stdin: {
      resolveDir: dir,
      contents: `import own from "./server.ts";
  import {start} from ${JSON.stringify(join(lib, "worker.ts"))};
  export default own;
  if(process.argv[2]==="run")start(own);`,
    },
    alias: { "#finance/server": join(lib, "server.ts") },
  });
  if (
    Object.keys(server.metafile.inputs).some((file) =>
      /packages\/(?:db|storage)\/|generated\/prisma|\/env\.ts$/.test(file),
    ) ||
    /OWN_DATABASE_URL|NIHO_FINANCE_APP_DATABASE_URL|@niho-finance\/db|\/generated\/prisma\//.test(
      server.outputFiles[0].text,
    )
  )
    throw new Error("own: forbidden server dependency");
  const bytes = server.outputFiles[0].contents;
  const file = join(output, "server.mjs");
  writeFileSync(file, bytes);
  const child = spawnSync(
    process.execPath,
    [
      ...(output.startsWith("/own-dist/") ? ["--permission", "--allow-fs-read=/own-dist"] : []),
      "--input-type=module",
      "-e",
      `
  import {writeFileSync} from "node:fs";
  import own from ${JSON.stringify(pathToFileURL(file).href)};
  const api=own.api.map(({run,input,...rest})=>{
   if(typeof run!=="function" || typeof input?.safeParseAsync!=="function")throw new Error();
   return rest;
  });
  const changes=Object.fromEntries(Object.entries(own.changes).map(([name,{run,...rest}])=>{
   if(typeof run!=="function")throw new Error();
   return [name,rest];
  }));
  writeFileSync(3,JSON.stringify({...own,api,changes}));
 `,
    ],
    {
      env: {},
      stdio: ["ignore", "ignore", "ignore", "pipe"],
      timeout: 5000,
      killSignal: "SIGKILL",
      maxBuffer: 1024 * 1024,
    },
  );
  if (child.status !== 0) throw new Error("own: server.ts の宣言を確認してください");
  const view = await renderView(web, dir);
  if (sourceSha256 !== sourceHash(dir)) throw new Error("own: 作成中に変更されました");
  const { manifest } = validateManifest({
    ...JSON.parse(child.output[3]),
    ...info.data,
    serverSha256: createHash("sha256").update(bytes).digest("hex"),
    sourceSha256,
    viewSha256: createHash("sha256").update(view).digest("hex"),
  });
  const json = JSON.stringify(manifest);

  writeFileSync(join(output, "manifest.json"), json);
  writeFileSync(join(output, "view.html"), view);
  return manifest;
}
