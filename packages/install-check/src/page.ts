import { assess, type Answers, type Status } from "./assess";
import { parseServerReport } from "./server-report";

const overallLabels: Record<Status, string> = {
  blocked: "この形では使えません",
  work: "自社のシステムかサーバーに作業が要ります",
  unknown: "確かめることが残っています",
  setting: "標準の手順で入れられます",
  ready: "標準の手順で入れられます",
};
const labels: Record<Status, string> = {
  ready: "そのまま使えます",
  setting: "設定で使えます",
  work: "作業が要ります",
  unknown: "確かめてください",
  blocked: "この形では使えません",
};
const groups = [
  ["system", "自社のシステムを直す人"],
  ["server", "サーバーを置く人"],
  ["self", "確かめる人"],
] as const;

const form = document.querySelector("form")!;
const report = document.querySelector<HTMLTextAreaElement>("#report")!;
const error = document.getElementById("error")!;
const overall = document.getElementById("overall")!;
const details = document.getElementById("details")!;
const controls = document.getElementById("controls")!;
const message = document.getElementById("message")!;
const fallback = document.querySelector<HTMLTextAreaElement>("#fallback")!;
let resultText = "";

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text: string) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function render({ overall: status, findings, needsEngineer }: ReturnType<typeof assess>) {
  overall.className = status;
  overall.textContent = overallLabels[status];
  const lines = [overallLabels[status]];
  if (needsEngineer) {
    const note = "つなぐ作業を頼む先が要ります。";
    details.append(element("p", note));
    lines.push(note);
  }
  if (findings.some((item) => item.action)) {
    details.append(element("h3", "やること"));
    lines.push("", "やること");
    for (const [who, title] of groups) {
      const actions = findings.flatMap((item) =>
        item.action?.who === who ? [item.action.text] : [],
      );
      if (!actions.length) continue;
      const list = document.createElement("ul");
      for (const action of actions) list.append(element("li", action));
      details.append(element("h4", title), list);
      lines.push(title, ...actions.map((action) => "・" + action));
    }
  }
  lines.push("");
  for (const item of findings) {
    const article = document.createElement("article");
    const title = element("h3", item.title);
    const label = element("strong", labels[item.status]);
    label.className = item.status;
    title.append(label);
    article.append(title, element("p", item.text));
    details.append(article);
    lines.push(item.title + "　" + labels[item.status], item.text);
  }
  resultText = lines.join("\n");
}

function update() {
  const answers: Answers = Object.fromEntries(new FormData(form));
  const empty = Object.keys(answers).length === 0;
  document.getElementById("empty")!.hidden = !empty;
  document.getElementById("server")!.hidden = answers.place !== "server";
  controls.hidden = empty;
  details.replaceChildren();
  message.textContent = "";
  fallback.hidden = true;
  fallback.value = "";
  error.textContent = "";
  resultText = "";
  if (empty) {
    overall.textContent = "";
    return;
  }
  const parsed =
    answers.place === "server" && report.value.trim() ? parseServerReport(report.value) : null;
  if (parsed && !parsed.ok)
    error.textContent =
      "結果を読み取れませんでした。check-server.sh の出力を、そのまま貼り付けてください。";
  render(assess(answers, parsed?.ok ? parsed.report : null));
}

async function copy() {
  const text = resultText;
  try {
    await navigator.clipboard.writeText(text);
    if (text === resultText) message.textContent = "コピーしました";
  } catch {
    if (text !== resultText) return;
    message.textContent = "選択した文をコピーしてください";
    fallback.hidden = false;
    fallback.value = text;
    fallback.focus();
    fallback.select();
  }
}

form.addEventListener("input", update);
document.getElementById("copy")!.addEventListener("click", () => {
  void copy();
});
document.getElementById("save")!.addEventListener("click", () => {
  const link = document.createElement("a");
  link.download = "niho-install-check.txt";
  link.href = URL.createObjectURL(new Blob([resultText], { type: "text/plain;charset=utf-8" }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});
document.getElementById("reset")!.addEventListener("click", () => {
  form.reset();
  update();
  form.querySelector("input")!.focus();
});
update();
