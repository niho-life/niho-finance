"use client";
import { useEffect, useRef, useState } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { callApi, destination, height, parseMessage } from "./frame";
import type { frameConfig } from "./access";
import type { PageProps, CardProps } from "./web";

type View = { config: NonNullable<ReturnType<typeof frameConfig>>; name: string } & (
  { kind: "page"; props: PageProps } | { kind: "card"; props: CardProps }
);

function theme() {
  const style = getComputedStyle(document.documentElement);
  return Object.fromEntries(
    [
      "--primary",
      "--primary-ink",
      "--primary-soft",
      "--bg",
      "--surface",
      "--surface-2",
      "--text",
      "--muted",
      "--border",
      "--border-2",
      "color-scheme",
    ].map((key) => [key, style.getPropertyValue(key)]),
  );
}

export function OwnFrame({ title, ...view }: View & { title: string }) {
  const initial = JSON.stringify(view);
  return <Frame key={initial} initial={initial} title={title} />;
}

function Frame({ initial, title }: { initial: string; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState<{ text: string; status: number }>();
  const [size, setSize] = useState(80);
  useEffect(() => {
    const { config, ...view } = JSON.parse(initial) as View;
    const element = frame.current!;
    const token = crypto.randomUUID();
    const url = "/own-view/" + config.hash;
    const development = process.env.NODE_ENV === "development";
    const { port1: port, port2 } = new MessageChannel();
    const controller = new AbortController();
    let count = 0;
    let pending = 0;
    let number = 0;
    const timeout = setTimeout(fail, 15_000);
    const reset = setInterval(() => (count = 0), 10_000);
    const watch = development ? setInterval(() => void reloadChanged(), 1000) : undefined;
    function stop() {
      controller.abort();
      clearTimeout(timeout);
      clearInterval(reset);
      clearInterval(watch);
      window.removeEventListener("message", accept);
      port.close();
    }
    function fail() {
      if (controller.signal.aborted) return;
      stop();
      setFailed(true);
    }
    // The port goes once, to the document that this load of the frame started.
    function accept(event: MessageEvent<{ type?: string; token?: string } | null>) {
      if (
        event.source !== element.contentWindow ||
        event.origin !== "null" ||
        event.data?.type !== "own-ready" ||
        event.data.token !== token
      )
        return;
      window.removeEventListener("message", accept);
      element.contentWindow!.postMessage({ ...view, token, theme: theme() }, "*", [port2]);
    }
    async function receive(data: unknown) {
      if (++count > 1000) throw new Error();
      const message = parseMessage(data);
      if (message.type === "height") {
        clearTimeout(timeout);
        return setSize(height(message.height));
      }
      if (message.type === "open") {
        const target = destination(message, config.pages);
        // Only right after someone used the frame.
        if (navigator.userActivation.isActive && document.activeElement === element)
          location.assign(target);
        return;
      }
      if (message.number <= number || ++pending > 8) throw new Error();
      number = message.number;
      const { reply, notice } = await callApi(
        message,
        config.routes,
        config.hash,
        controller.signal,
      );
      pending--;
      if (controller.signal.aborted) return;
      if (notice) setNotice({ text: notice, status: reply.status });
      else if (reply.status >= 200 && reply.status < 300) setNotice(undefined);
      port.postMessage(reply);
    }
    async function reloadChanged() {
      const response = await fetch(url, { method: "HEAD", signal: controller.signal }).catch(
        () => null,
      );
      if (response?.status === 404) location.reload();
    }
    port.onmessage = ({ data }) => void receive(data).catch(fail);
    port.onmessageerror = fail;
    window.addEventListener("message", accept);
    element.src = url + "#" + token;
    return stop;
  }, [initial]);
  const reload = <Button onClick={() => location.reload()}>再読み込みする</Button>;
  if (failed)
    return (
      <div role="alert">
        <p>表示できませんでした</p>
        {reload}
      </div>
    );
  return (
    <>
      {notice && (
        <div role="alert" className="mb-3 flex flex-wrap items-center gap-3">
          <p>{notice.text}</p>
          {notice.status === 401 ? (
            <a href={location.href} target="_blank" rel="noopener" className={buttonClass()}>
              別のタブでログインする
            </a>
          ) : (
            reload
          )}
        </div>
      )}
      <iframe
        ref={frame}
        title={title}
        sandbox="allow-scripts allow-forms"
        referrerPolicy="no-referrer"
        allow=""
        className="block w-full min-w-0 border-0"
        style={{ height: size }}
      />
    </>
  );
}
