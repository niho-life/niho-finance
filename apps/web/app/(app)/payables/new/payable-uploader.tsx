"use client";

import { useRouter } from "next/navigation";
import { Uploader } from "../../documents/_components/uploader";

export function PayableUploader() {
  const router = useRouter();
  return (
    <div className="mb-4">
      <Uploader
        compact
        onSaved={({ saved, duplicates }) => {
          const id = saved[0] ?? duplicates[0];
          if (id) router.push(`/payables/new?document=${encodeURIComponent(id)}`);
        }}
      />
    </div>
  );
}
