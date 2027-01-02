import { configure } from "./setup.ts";
import { healthy, paths, send } from "./send.ts";
import { Failed, Notice } from "./storage.ts";

const messages = {
  settings: "置き場の設定を確認してください",
  denied: "置き場の権限を確認してください",
  unreachable: "置き場に接続できません",
  backup: "控えを確認してください",
};
const [command, ...args] = process.argv.slice(2);
try {
  if (command === "send") await send();
  else if (command === "setup" || command === "fetch") await configure(command, args, paths);
  else if (command === "health") process.exitCode = healthy() ? 0 : 1;
  else {
    console.log(
      "使い方: offsite.mjs send | setup [--off | --confirm] | fetch [控えの名前] | health",
    );
    if (command) process.exitCode = 1;
  }
} catch (error) {
  console.error(
    error instanceof Failed
      ? messages[error.reason]
      : error instanceof Notice
        ? error.message
        : "設定とファイルを確認してください",
  );
  process.exitCode = 1;
}
