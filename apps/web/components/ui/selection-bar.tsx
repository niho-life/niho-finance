"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

export function SelectionBar({ label, children }: { label: string; children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = bar.current!;
    const style = document.documentElement.style;
    const measure = () => style.setProperty("--selection-height", `${element.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      style.removeProperty("--selection-height");
    };
  }, []);
  return (
    <div
      ref={bar}
      role="region"
      aria-label={label}
      className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-30 flex flex-wrap items-center gap-1.5 border-y border-border bg-surface px-3 py-2 text-[13px] shadow-float md:bottom-0 md:gap-2 md:left-[76px] lg:left-[216px]"
    >
      {children}
    </div>
  );
}
