// 枠の中と、枠の文書を単独で開いた画面の両方で動かす。どちらも外の物を参照しない。
export async function probe() {
  const reached: string[] = [];
  const attempt = async (name: string, run: () => unknown) => {
    try {
      await run();
      reached.push(name);
    } catch {
      return;
    }
  };
  const external = "https://example.invalid/probe";
  const host = location.origin;
  await Promise.all([
    attempt("document.cookie", () => document.cookie),
    attempt("localStorage", () => localStorage.length),
    attempt("parent.document", () => {
      const body = parent.document.body;
      if (body === document.body) throw new Error();
      return body;
    }),
    attempt("画面", () => fetch(host + "/settings")),
    attempt("API", () => fetch(host + "/api/comments")),
    attempt("fetch", () => fetch(external)),
    attempt(
      "img",
      () =>
        new Promise<void>((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve();
          img.onerror = () => reject(new Error());
          img.src = external + "?img";
        }),
    ),
  ]);
  return reached;
}
export function submit() {
  const form = document.createElement("form");
  form.action = "https://example.invalid/probe?form";
  form.method = "post";
  document.body.append(form);
  form.submit();
}
