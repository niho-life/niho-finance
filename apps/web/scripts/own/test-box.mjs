import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { createConnection, createServer } from "node:net";
import { pathToFileURL } from "node:url";
import { link } from "./link.mjs";

export async function testBox(t, source) {
  const out = mkdtempSync(join(tmpdir(), "own-"));
  const manifest = await link(source, false, out);
  const dist = join(out, "dist");
  const hash = createHash("sha256")
    .update(readFileSync(join(dist, "manifest.json")))
    .digest("hex");
  const path =
    process.platform === "win32" ? "\\\\.\\pipe\\own-" + randomUUID() : join(out, "box.sock");
  const probe = createServer();
  probe.listen(path);
  try {
    await once(probe, "listening");
    probe.close();
    await once(probe, "close");
  } catch (error) {
    if (error.code !== "EPERM") throw error;
    t.after(() => rmSync(out, { recursive: true, force: true }));
    return {
      path,
      hash,
      manifest,
      dist,
      connect() {
        const script = `import {Socket} from "node:net";import {connect} from ${JSON.stringify(pathToFileURL(join(dist, "box.mjs")).href)};connect(new Socket({fd:3}));`;
        const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
          stdio: ["ignore", "ignore", "ignore", "pipe"],
          env: { NODE_ENV: "production" },
        });
        const socket = child.stdio[3];
        queueMicrotask(() => socket.emit("connect"));
        return socket;
      },
    };
  }
  const child = spawn(process.execPath, [join(dist, "box.mjs")], {
    env: { NODE_ENV: "production", NIHO_FINANCE_OWN_SOCKET: path },
    stdio: "ignore",
  });
  t.after(async () => {
    if (child.exitCode === null) {
      const stopped = once(child, "exit");
      child.kill();
      await stopped;
    }
    rmSync(out, { recursive: true, force: true });
  });
  for (let i = 0; i < 100; i++) {
    const socket = createConnection(path);
    try {
      await once(socket, "connect");
      socket.end();
      await once(socket, "close");
      return { path, hash, manifest, dist };
    } catch {
      await sleep(20);
    }
  }
  throw new Error("box did not start");
}
