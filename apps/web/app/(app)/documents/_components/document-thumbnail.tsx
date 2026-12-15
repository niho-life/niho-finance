"use client";

import { useState } from "react";

// A document preview uses the authenticated endpoint directly, including its no-store headers.
export function DocumentThumbnail({ url, label }: { url: string | null; label: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded-md bg-surface-2">
      {url && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={url}
          alt=""
          loading="lazy"
          className="size-full object-contain"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="px-1 text-center text-[12px] font-bold text-muted">{label}</span>
      )}
    </div>
  );
}
