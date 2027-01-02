import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";

export async function renderView(web, dir) {
  const entry = join(dir, "web.tsx");
  const lib = join(web, "lib/own");
  const script = await build({
    absWorkingDir: web,
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
    minify: true,
    legalComments: "none",
    nodePaths: [resolve(web, "../../node_modules")],
    alias: { "#finance/web": join(lib, "web.tsx"), "@": web },
    stdin: {
      resolveDir: web,
      contents: `
      import {start} from "./scripts/own/frame";
      start(() => ${existsSync(entry) ? "import(" + JSON.stringify(entry) + ").then(m=>m.default)" : "Promise.resolve({pages:{},cards:{}})"});
    `,
    },
    metafile: true,
  });
  if (
    script.outputFiles.length !== 1 ||
    Object.keys(script.metafile.inputs).some((file) =>
      /packages\/(?:db|storage)\/|generated\/prisma|\/own\/server\.ts/.test(file),
    )
  )
    throw new Error("own: forbidden web dependency");
  const css = join(web, "app/globals.css");
  const source = readFileSync(css, "utf8")
    .replace(/@source not .*?;/g, "")
    .replace(
      '@import "tailwindcss";',
      `@import "tailwindcss" source(none);
    @source "${dir.replaceAll("\\", "/")}";
    @source "../components/ui/button.tsx";
    @source "../components/ui/form.tsx";
    @source "../components/ui/table.tsx";
    @source "../lib/own/web.tsx";`,
    );
  const style = await postcss([tailwind({ base: web, optimize: true })]).process(source, {
    from: css,
  });
  return (
    '<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' +
    style.css.replace(/<\/style/gi, "<\\/style") +
    'body{overflow-wrap:anywhere;display:flow-root}input,select,button{max-width:100%}</style><body><div id="root"></div><script nonce="OWN_NONCE">' +
    script.outputFiles[0].text.replace(/<\/script/gi, "<\\/script") +
    "</script></body></html>"
  );
}
