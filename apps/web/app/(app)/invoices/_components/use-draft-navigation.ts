"use client";

import { useEffect, useState } from "react";

/** Protect the editor on app navigation and when the tab is closed or reloaded. */
export function useDraftNavigation(dirty: boolean) {
  const [destination, setDestination] = useState<string | null>(null);

  useEffect(() => {
    if (!dirty) return;
    function leave(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    function follow(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (
        !(link instanceof HTMLAnchorElement) ||
        link.target ||
        link.download ||
        link.origin !== window.location.origin
      )
        return;
      const destination = link.pathname + link.search + link.hash;
      if (destination === window.location.pathname + window.location.search + window.location.hash)
        return;
      event.preventDefault();
      setDestination(destination);
    }
    window.addEventListener("beforeunload", leave);
    window.document.addEventListener("click", follow, true);
    return () => {
      window.removeEventListener("beforeunload", leave);
      window.document.removeEventListener("click", follow, true);
    };
  }, [dirty]);

  return { destination, cancelNavigation: () => setDestination(null) };
}
