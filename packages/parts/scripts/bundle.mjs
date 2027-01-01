import { readFileSync } from "node:fs";
import { build } from "esbuild";

const IMPURE = /\bprocess\.env\b|(?<![.\w])fetch\(|\bnew Date\(\)|\bDate\.now\(|\bMath\.random\(/;

/** @param {string} path @param {string} content */
export function checkPure(path, content) {
  const line = content.split("\n").findIndex((text) => IMPURE.test(text));
  if (line >= 0)
    throw new Error(`${path}:${line + 1} uses the environment, time, randomness or network`);
}

/** @param {import("esbuild").BuildOptions} options */
export async function bundle(options) {
  // Zod exports its whole utility namespace. Parts never call its random string generator.
  const result = await build({
    ...options,
    metafile: true,
    write: false,
    plugins: [
      {
        name: "zod-without-random-string",
        setup(builder) {
          builder.onLoad({ filter: /[/]zod[/]v4[/]core[/]util\.js$/ }, ({ path }) => {
            const contents = readFileSync(path, "utf8").replace(
              /^export function randomString\(length = 10\) \{[^{}]*\{[^{}]*Math\.random\(\)[^{}]*\}[^{}]*\}/m,
              'export function randomString() { throw new Error("Random strings are unavailable"); }',
            );
            return { contents, loader: "js" };
          });
        },
      },
    ],
  });
  for (const file of result.outputFiles) checkPure(file.path, file.text);
  return result;
}
