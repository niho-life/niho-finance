import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const sheet = "apps/web/components/ui/sheet.tsx";
const files = execFileSync("git", ["ls-files", "-z", "apps/web"], { encoding: "utf8" })
  .split("\0")
  .filter((path) => path !== sheet && /\.(?:[cm]?[jt]sx?|css|scss|html)$/.test(path));
const vertical =
  /(?<![\w-])!?border-(?:l|s)(?:-|\b)|\bborder-(?:left|inline-start)\b|\bborder(?:Left|InlineStart)\w*/u;
for (const file of files) {
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, index) => {
    if (vertical.test(line)) {
      console.error(`${file}:${index + 1}: 片側の縦罫線は Sheet の枠に限ります。`);
      process.exitCode = 1;
    }
  });
}
