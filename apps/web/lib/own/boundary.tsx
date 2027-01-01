"use client";
import { lazy, Suspense, Component, useRef, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Button } from "@/components/ui/button";

import type { PageProps, CardProps } from "./web";
class Boundary extends Component<{ children: ReactNode }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? (
      <div role="alert">
        <p>表示できませんでした</p>
        <Button onClick={() => location.reload()}>再読み込みする</Button>
      </div>
    ) : (
      this.props.children
    );
  }
}
// A separate root keeps React's caught errors out of the host's logger and skips server rendering.
export function OwnView({ children }: { children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const root = useRef<Root>(null);
  useEffect(() => {
    // A container takes one root, and effects can run again on the same host.
    const container = document.createElement("div");
    host.current!.append(container);
    const mounted = createRoot(container, {
      onCaughtError: () => {},
      onUncaughtError: () => {},
      onRecoverableError: () => {},
    });
    root.current = mounted;
    return () => {
      container.remove();
      queueMicrotask(() => mounted.unmount());
    };
  }, []);
  useEffect(() => {
    root.current!.render(
      <Boundary>
        <Suspense fallback={null}>{children}</Suspense>
      </Boundary>,
    );
  }, [children]);
  return <div ref={host} />;
}
const Page = lazy(async () => {
  const { default: web } = await import("@/.own/web");
  return {
    default: ({ name, props }: { name: string; props: PageProps }) => {
      const View = web.pages[name as keyof typeof web.pages] as React.ComponentType<PageProps>;
      return <View {...props} />;
    },
  };
});
const Card = lazy(async () => {
  const { default: web } = await import("@/.own/web");
  return {
    default: ({ on, props }: { on: string; props: CardProps }) => {
      const View = web.cards[on as keyof typeof web.cards] as React.ComponentType<CardProps>;
      return <View {...props} />;
    },
  };
});
export function OwnPage({ name, props }: { name: string; props: PageProps }) {
  return (
    <OwnView key={name}>
      <Page name={name} props={props} />
    </OwnView>
  );
}
export function OwnCard({ on, props }: { on: string; props: CardProps }) {
  return (
    <OwnView key={props.id}>
      <Card on={on} props={props} />
    </OwnView>
  );
}
