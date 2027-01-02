import { claimWebhook, deliverWebhook, queueWebhooks, stopOwnChanges } from "@niho-finance/db";
import { approvedRelease, release, ownInvalid, refreshApproval } from "@/lib/own/declaration";
import { createConnection } from "node:net";
import { sendWebhook } from "./webhook-transport";
import type { JobContext } from "./run";

export async function webhooksJob({ prisma, startedAt }: JobContext) {
  const claimUntil = startedAt.getTime() + 50_000;
  const skipped = new Set<string>();
  const running = new Map<string, Promise<void>>();
  let sent = 0;
  let failed = 0;
  let claimed = 0;
  let internalError = false;
  try {
    await refreshApproval();
    const own = approvedRelease();
    if (!release() && !ownInvalid()) await stopOwnChanges(prisma);
    const sendOwn =
      own && Object.keys(own.manifest.changes).length && (await reachable(own.path))
        ? (await import("@/lib/own/runtime")).sendOwn(prisma, own)
        : undefined;
    if (!sendOwn) skipped.add("own");
    if (!(await queueWebhooks(prisma))) return { sent, failed };
    while (claimed < 100 && Date.now() < claimUntil) {
      // One in flight per endpoint. A failed endpoint sits out the rest of this tick.
      const claim =
        running.size < 4
          ? await claimWebhook(prisma, new Date(), [...skipped, ...running.keys()])
          : undefined;
      if (!claim) {
        if (!running.size) break;
        await Promise.race(running.values());
        continue;
      }
      claimed++;
      const task = (
        claim.endpointId === "own"
          ? deliverWebhook(prisma, claim, sendWebhook, sendOwn)
          : deliverWebhook(prisma, claim, sendWebhook)
      )
        .then((result) => {
          if (result === "done" || /^2\d\d$/.test(result)) sent++;
          else {
            if (result !== "paused") failed++;
            skipped.add(claim.endpointId);
          }
        })
        .catch(() => {
          internalError = true;
          failed++;
          skipped.add(claim.endpointId);
        })
        .finally(() => running.delete(claim.endpointId));
      running.set(claim.endpointId, task);
    }
  } catch {
    internalError = true;
  }
  await Promise.all(running.values());
  return internalError ? { ok: false, sent, failed, error: "通知処理失敗" } : { sent, failed };
}

function reachable(path: string) {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection(path);
    socket.setTimeout(1000);
    socket.once("timeout", () => socket.destroy());
    socket.once("error", () => resolve(false));
    socket.once("close", () => resolve(false));
    socket.once("connect", () => {
      resolve(true);
      socket.destroy();
    });
  });
}
