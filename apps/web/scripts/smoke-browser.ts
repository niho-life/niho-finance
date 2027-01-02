import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

type Message = {
  id?: number;
  method?: string;
  result?: Record<string, unknown>;
  error?: { message: string };
  params?: {
    entry?: { text: string };
    args?: { value: string }[];
    response?: { url: string; mimeType: string; status: number };
  };
};

async function connect(profile: string) {
  const file = join(profile, "DevToolsActivePort");
  let port = "";
  for (let i = 0; i < 100 && !port; i++) {
    port = (await readFile(file, "utf8").catch(() => "")).split("\n")[0]!;
    if (!port) await delay(100);
  }
  if (!port) throw new Error("Chrome の DevTools が起動しません");
  const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as {
    type: string;
    webSocketDebuggerUrl: string;
  }[];
  const page = targets.find((target) => target.type === "page");
  if (!page) throw new Error("Chrome のタブがありません");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await once(socket, "open");
  return socket;
}

async function inspect(socket: WebSocket, origin: URL, routes: readonly [string, string][]) {
  let id = 0;
  const pending = new Map<number, (message: Message) => void>();
  const violations: string[] = [];
  const logs: string[] = [];
  const pdfs = new Set<string>();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as Message;
    if (message.id) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
    const response = message.params?.response;
    if (response?.mimeType === "application/pdf" && response.status === 200) pdfs.add(response.url);
    const text = message.params?.entry?.text ?? message.params?.args?.[0]?.value;
    if (typeof text !== "string") return;
    if (text.startsWith("CSP_EVENT ")) violations.push(text);
    else if (/content security policy|\bCSP\b/iu.test(text)) logs.push(text);
  });
  async function send(method: string, params: Record<string, unknown> = {}) {
    const reply = new Promise<Message>((resolve) => pending.set(++id, resolve));
    socket.send(JSON.stringify({ id, method, params }));
    const message = await reply;
    if (message.error) throw new Error(message.error.message);
    return message.result!;
  }
  async function evaluate(expression: string) {
    const response = await send("Runtime.evaluate", { expression, returnByValue: true });
    if (response.exceptionDetails) throw new Error("画面の操作に失敗しました");
    return (response.result as { value: unknown }).value;
  }
  async function waitFor(expression: string) {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(expression)) return;
      await delay(100);
    }
    throw new Error(`画面の確認に失敗しました ${expression}`);
  }
  async function open(path: string) {
    const url = new URL(path, origin).href;
    const response = await send("Page.navigate", { url });
    if (typeof response.errorText === "string") throw new Error(response.errorText);
    await waitFor(
      `location.origin === ${JSON.stringify(origin.origin)} && document.readyState === 'complete' && !!document.body.innerText.trim()`,
    );
  }
  function checkViolations() {
    if (violations.length || logs.length) throw new Error([...violations, ...logs].join("\n"));
  }

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Log.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `document.addEventListener('securitypolicyviolation', event => {
      console.error('CSP_EVENT ' + event.effectiveDirective + ' ' + event.blockedURI);
    })`,
  });
  for (const path of [
    "/",
    "/actions",
    "/books?tab=reports",
    "/books?tab=evidence",
    "/record",
    "/expenses",
    "/sales",
    "/closing",
    "/payroll",
    "/customers",
    "/customers/deals",
    "/settings",
    "/settings/users",
    "/settings/company",
    "/me",
    "/me/attendance",
    "/me/expenses",
    "/me/requests",
    "/forbidden",
  ]) {
    await open(path);
    checkViolations();
  }

  await open("/smoke-missing-page");
  await waitFor("document.body.innerText.includes('このページは見つかりません')");
  await open("/settings/partners");
  await waitFor("!!document.querySelector('a[href=\"/settings\"]')");
  await evaluate(
    `window.beforeNavigation = true; document.querySelector('a[href="/settings"]').click()`,
  );
  await waitFor("location.pathname === '/settings' && window.beforeNavigation");
  await open("/settings/partners");
  await waitFor(`!!document.querySelector('form input[name=name]') ||
    [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '取引先を追加')?.click()`);
  await evaluate(`const input = document.querySelector('form input[name=name]');
    input.value = '架空の取引先';
    input.form.requestSubmit()`);
  await waitFor("document.body.innerText.includes('取引先を追加しました')");

  const document = routes.find(([pattern]) => pattern === "/documents/[id]")![1];
  await open(document.replace("/documents/", "/books/evidence/"));
  const frame = "document.querySelector('iframe[src^=\"/api/documents/\"]')";
  await waitFor(`!!${frame}`);
  const pdf = await evaluate(`${frame}.src`);
  const targets = await send("Target.getTargets");
  const viewer = (targets.targetInfos as { url: string }[]).some(({ url }) =>
    url.startsWith("chrome-extension://"),
  );
  if (!viewer) await waitFor(`!!${frame}.contentDocument?.querySelector('embed, iframe')`);
  if (typeof pdf !== "string" || !pdfs.has(pdf)) throw new Error("PDF の応答を確認できません");
  checkViolations();
  // 'strict-dynamic' は、動いているプログラムが作った script を許す。防ぐのは HTML に混ざった物。
  await evaluate(`document.body.insertAdjacentHTML('beforeend',
    '<img src="data:," onerror="window.untrustedScriptRan = true">' +
    '<iframe srcdoc="<script>parent.untrustedScriptRan = true</' + 'script>"></iframe>')`);
  const refused = ["CSP_EVENT script-src-attr inline", "CSP_EVENT script-src-elem inline"];
  await waitFor(
    "document.querySelector('iframe[srcdoc]').contentDocument?.readyState === 'complete'",
  );
  for (let i = 0; i < 50 && violations.length < refused.length; i++) await delay(100);
  if (
    (await evaluate("window.untrustedScriptRan !== undefined")) ||
    violations.sort().join() !== refused.join() ||
    logs.some((log) => !/inline (?:script|event handler)/iu.test(log))
  )
    throw new Error(
      ["HTML に混ざったプログラムの拒否を確認できません", ...violations, ...logs].join("\n"),
    );
  console.log("Chrome: 画面操作・PDF・CSP の確認に成功しました");
}

export async function checkBrowser(origin: URL, routes: readonly [string, string][]) {
  const profile = await mkdtemp(join(tmpdir(), "niho-chrome-"));
  const chrome = spawn(
    process.env.CHROME_BIN ?? "google-chrome",
    [
      "--headless",
      "--disable-background-networking",
      "--no-first-run",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const stopped = once(chrome, "close");
  let socket: WebSocket | undefined;
  const timeout = setTimeout(() => chrome.kill("SIGKILL"), 170_000);
  try {
    await Promise.race([
      (async () => {
        socket = await connect(profile);
        await inspect(socket, origin, routes);
      })(),
      stopped.then(() => {
        throw new Error("Chrome が終了しました");
      }),
    ]);
  } finally {
    clearTimeout(timeout);
    socket?.close();
    chrome.kill();
    await stopped;
    await rm(profile, { recursive: true, force: true });
  }
}
