import type { Readable, Writable } from "node:stream";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  readFileSync,
  realpathSync,
  chmodSync,
  lstatSync,
  unlinkSync,
  readdirSync,
  readlinkSync,
} from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Lines, encode, run, resultLimit, MB } from "./protocol";

const dir = import.meta.dirname;
const serverFile = join(dir, "server.mjs");
function release() {
  const file = readFileSync(join(dir, "manifest.json"));
  const manifest = JSON.parse(file.toString()) as { serverSha256: string };
  const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  if (sha(readFileSync(serverFile)) !== manifest.serverSha256) throw new Error("release");
  return sha(file);
}
const current = release();
const dev = process.env.NODE_ENV === "development";
const windows = process.platform === "win32";
const contained = process.env.NIHO_FINANCE_OWN_CONTAINER === "1";
const children = new Set<number>();
function stop(pid: number) {
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") process.exit(1);
  }
}
async function reap() {
  // Only in the container: what is left without a parent there came from the company's code.
  if (!contained) return;
  for (let attempt = 0; attempt < 20; attempt++) {
    const stray = readdirSync("/proc")
      .filter((p) => /^\d+$/.test(p) && !["1", String(process.pid)].includes(p))
      .filter((p) => {
        try {
          return /^PPid:\s+1$/m.test(readFileSync("/proc/" + p + "/status", "utf8"));
        } catch {
          return false;
        }
      });
    if (!stray.length) return;
    for (const pid of stray) stop(Number(pid));
    await sleep(10);
  }
  process.exit(1);
}
function launch() {
  const args = ["--max-old-space-size=96"];
  const flag = ["--permission", "--experimental-permission"].find((f) =>
    process.allowedNodeEnvironmentFlags.has(f),
  );
  if (flag) args.push(flag, "--allow-fs-read=" + serverFile);
  const output = process.env.NODE_ENV === "production" ? "ignore" : "inherit";
  const child = spawn(process.execPath, [...args, serverFile, "run"], {
    env: {} as NodeJS.ProcessEnv,
    detached: !windows,
    stdio: ["ignore", output, output, "pipe", "pipe"],
    windowsHide: true,
  });
  if (child.pid) children.add(child.pid);
  return child;
}
let count = 0;
const sockets = new Set<Socket>();
const waiting: Socket[] = [];
/** The screens open the next run as soon as one ends, before its processes are gone here. */
export function connect(socket: Socket) {
  if (count < 2) {
    serve(socket);
    return;
  }
  socket.on("error", () => socket.destroy());
  if (waiting.length < 2) waiting.push(socket);
  else socket.destroy();
}
function free() {
  count--;
  let next = waiting.shift();
  while (next?.destroyed) next = waiting.shift();
  if (next) serve(next);
}
function serve(socket: Socket) {
  count++;
  sockets.add(socket);
  let child: ChildProcess | undefined;
  let timer = setTimeout(() => socket.destroy(), 20000);
  let terminal: string | undefined;
  let stopped = false;
  const incoming = new Lines();
  const outgoing = new Lines(resultLimit);
  function kill() {
    if (stopped || !child?.pid) return;
    stopped = true;
    stop(windows ? child.pid : -child.pid);
  }
  function fail() {
    terminal = undefined;
    kill();
    socket.destroy();
  }
  socket.on("error", fail);
  socket.on("close", () => {
    clearTimeout(timer);
    sockets.delete(socket);
    kill();
    if (!child) free();
  });
  socket.on("data", (chunk) => {
    try {
      incoming.push(chunk, (raw) => {
        if (!child) {
          if (socket.writableEnded) throw new Error("protocol");
          const request = run.parse(raw);
          if (request.hash !== (dev ? release() : current)) {
            socket.end(encode({ type: "failed", kind: "release" }));
            return;
          }
          clearTimeout(timer);
          timer = setTimeout(fail, request.remaining);
          child = launch();
          const pid = child.pid;
          const write = child.stdio[3] as Writable;
          const read = child.stdio[4] as Readable;
          child.on("error", fail);
          write.on("error", fail);
          read.on("error", fail);
          let orphans: Promise<void> | undefined;
          child.once("exit", () => {
            kill();
            if (pid) children.delete(pid);
            orphans = reap();
          });
          child.once("close", () => {
            if (pid) children.delete(pid);
            void (orphans ?? reap()).then(
              () => {
                free();
                if (!terminal || socket.destroyed) {
                  socket.destroy();
                  return;
                }
                try {
                  outgoing.finish();
                  socket.end(terminal);
                } catch {
                  fail();
                }
              },
              () => process.exit(1),
            );
          });
          read.on("data", (data: Buffer) => {
            try {
              outgoing.push(data, (value, size) => {
                if (terminal || !value || typeof value !== "object" || !("type" in value))
                  throw new Error("protocol");
                if (value.type === "ask") {
                  if (size > MB) throw new Error("size");
                  if (!socket.write(encode(value))) read.pause();
                  return;
                }
                if (value.type !== "done" && value.type !== "failed") throw new Error("protocol");
                terminal = encode(value, resultLimit);
                kill();
              });
            } catch {
              fail();
            }
          });
          socket.on("drain", () => read.resume());
          write.on("drain", () => socket.resume());
        } else if (terminal) throw new Error("protocol");
        if (!(child.stdio[3] as Writable).write(encode(raw))) socket.pause();
      });
    } catch {
      fail();
    }
  });
}
// A release is opened through the `current` link.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const path = process.env.NIHO_FINANCE_OWN_SOCKET;
  if (!path) throw new Error("NIHO_FINANCE_OWN_SOCKET required");
  if (!windows && existsSync(path)) {
    if (!lstatSync(path).isSocket()) throw new Error("socket required");
    unlinkSync(path);
  }
  if (contained) {
    const link = "/own/current";
    const version = dir.split("/").at(-1);
    setInterval(() => {
      try {
        if (readlinkSync(link) === version) return;
      } catch {
        /* removed */
      }
      process.exit(0);
    }, 1000);
  }
  const server = createServer(connect);
  server.listen(path, () => {
    if (!windows) chmodSync(path, 0o666);
  });
  process.on("SIGTERM", () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  });
}
