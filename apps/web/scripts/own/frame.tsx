import { createRoot } from "react-dom/client";
import type { ComponentType } from "react";
import { connectFrame, type PageProps, type CardProps } from "../../lib/own/web";

type Views = {
  pages: Record<string, ComponentType<PageProps>>;
  cards: Record<string, ComponentType<CardProps>>;
};
type Initial = {
  kind: "page" | "card";
  name: string;
  props: PageProps & CardProps;
  theme: Record<string, string>;
  token: string;
};

export function start(load: () => Promise<Views>) {
  // 単独で開いた文書には、移動先を制限する親がいない。
  if (window.parent === window) return;
  // CSP は WebRTC の通信を制限しない。会社のプログラムを読む前に外す。
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"])
    Reflect.deleteProperty(window, name);
  const token = location.hash.slice(1);
  function receive(event: MessageEvent<Initial | null>) {
    const port = event.ports[0];
    if (event.source !== window.parent || event.origin !== location.origin || !port) return;
    if (event.data?.token !== token) return;
    window.removeEventListener("message", receive);
    const fail = () => {
      // 空の知らせは形に合わないので、親はつなぎを閉じて失敗を表示する。
      port.postMessage("");
      port.close();
    };
    window.addEventListener("pagehide", fail);
    connectFrame(port);
    const { kind, name, props, theme } = event.data;
    for (const [property, value] of Object.entries(theme))
      document.documentElement.style.setProperty(property, value);
    const host = document.getElementById("root")!;
    const root = createRoot(host, { onUncaughtError: fail });
    void load()
      .then((views) => {
        const View = kind === "page" ? views.pages[name] : views.cards[name];
        if (!View) throw new Error();
        root.render(<View {...props} />);
        new ResizeObserver(() =>
          port.postMessage(
            JSON.stringify({
              type: "height",
              height: Math.ceil(host.getBoundingClientRect().height),
            }),
          ),
        ).observe(host);
      })
      .catch(fail);
  }
  window.addEventListener("message", receive);
  window.parent.postMessage({ type: "own-ready", token }, location.origin);
}
