import { get } from "node:https";
import { limits, repo, hash, requireThat } from "./format.mjs";

const prefix = "https://github.com/" + repo + "/releases/";
export function destination(name) {
  const max = {
    "keys.json": limits.keys,
    "keys.sig": 64,
    "releases.json": limits.releases,
    "releases.sig": 64,
  };
  if (Object.hasOwn(max, name)) return max[name];
  requireThat(name.endsWith(".tar") && hash(name.slice(0, -4)));
  return limits.tar;
}
export function redirect(url, name) {
  const target = new URL(url);
  requireThat(
    !target.username &&
      !target.password &&
      !target.hash &&
      target.protocol === "https:" &&
      !target.port,
  );
  if (target.hostname === "github.com") {
    const path = target.href.slice(prefix.length);
    requireThat(
      target.href.startsWith(prefix) &&
        /^download\/v\d+\.\d+\.\d+\//.test(path) &&
        path.endsWith("/" + name) &&
        path.split("/").length === 3 &&
        !target.search,
    );
  } else
    requireThat(
      target.hostname === "release-assets.githubusercontent.com" &&
        target.pathname.startsWith("/github-production-release-asset/"),
    );
  return target;
}
async function download(name) {
  const max = destination(name);
  let url = new URL(prefix + "latest/download/" + name);
  const signal = AbortSignal.timeout(60000);
  for (let i = 0; i < 4; i++) {
    const res = await new Promise((resolve, reject) =>
      get(url, { signal, headers: { "User-Agent": "Node.js" } }, resolve).on("error", reject),
    );
    if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
      res.destroy();
      url = redirect(new URL(res.headers.location, url), name);
      continue;
    }
    requireThat(
      res.statusCode === 200 && Number(res.headers["content-length"] ?? 0) <= max,
      "download",
    );
    let total = 0;
    for await (const chunk of res) {
      total += chunk.length;
      requireThat(total <= max, "size");
      process.stdout.write(chunk);
    }
    return;
  }
  requireThat(false, "download");
}
if (process.argv[1] === import.meta.filename)
  download(process.argv[2]).catch(() => {
    console.error("download");
    process.exitCode = 1;
  });
