import { execFile } from "node:child_process";
import { readdir, readFile, readlink } from "node:fs/promises";

/**
 * The loopback TCP ports a process listens on. An agy window started with a preset
 * `ANTIGRAVITY_SERVER_CSRF_TOKEN` runs its language server inside the agy process, on a port it
 * picks, so the daemon looks for the ports of that one process and tries each (`findLsAddress` in
 * agy-relay.ts). Linux reads `/proc`; macOS asks `lsof`; Windows asks `netstat -ano`. Empty on any
 * failure.
 */
export interface PortIo {
  readText(path: string): Promise<string>;
  readDir(path: string): Promise<string[]>;
  readLink(path: string): Promise<string>;
  run(file: string, args: string[]): Promise<string>;
}

export const defaultPortIo: PortIo = {
  readText: (p) => readFile(p, "utf8"),
  readDir: (p) => readdir(p),
  readLink: (p) => readlink(p),
  run: (file, args) =>
    new Promise((resolve, reject) => {
      execFile(
        file,
        args,
        { timeout: 10_000, windowsHide: true, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
        (err, stdout) => (err ? reject(err) : resolve(stdout)),
      );
    }),
};

const LOOPBACK_V4 = /^127\./;
const isLoopback = (host: string): boolean =>
  LOOPBACK_V4.test(host) || host === "::1" || host === "[::1]" || host === "localhost";

const unique = (ports: number[]): number[] =>
  [...new Set(ports)].filter((p) => Number.isInteger(p) && p > 0 && p < 65536);

/** `/proc/net/tcp` rows in LISTEN state on loopback, as inode to port. */
export function parseProcNetTcp(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of text.split("\n").slice(1)) {
    const f = line.trim().split(/\s+/);
    const [addr, port] = (f[1] ?? "").split(":");
    if (f[3] !== "0A" || addr === undefined || port === undefined || f[9] === undefined) continue;
    // IPv4 is one little-endian word (127.0.0.1 is 0100007F); IPv6 ::1 is four words.
    const v4 = addr.length === 8 && addr.endsWith("7F");
    const v6 = addr === "00000000000000000000000001000000";
    if (v4 || v6) out.set(f[9], Number.parseInt(port, 16));
  }
  return out;
}

/** `lsof -Fn` lines (`n127.0.0.1:5000`, `n[::1]:5000`) on loopback, as ports. */
export function parseLsof(text: string): number[] {
  const ports: number[] = [];
  for (const line of text.split("\n")) {
    const m = /^n(.+):(\d+)$/.exec(line.trim());
    if (m?.[1] !== undefined && isLoopback(m[1])) ports.push(Number(m[2]));
  }
  return unique(ports);
}

/** `netstat -ano` rows of `pid` listening on loopback, as ports. */
export function parseNetstat(text: string, pid: number): number[] {
  const ports: number[] = [];
  for (const line of text.split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    if (f[0] !== "TCP" || f[3] !== "LISTENING" || f[4] !== String(pid)) continue;
    const m = /^(.+):(\d+)$/.exec(f[1] ?? "");
    if (m?.[1] !== undefined && isLoopback(m[1])) ports.push(Number(m[2]));
  }
  return unique(ports);
}

export async function loopbackPorts(
  pid: number,
  platform: NodeJS.Platform,
  io: PortIo = defaultPortIo,
): Promise<number[]> {
  if (!Number.isInteger(pid) || pid <= 0) return [];
  try {
    if (platform === "win32") return parseNetstat(await io.run("netstat", ["-ano"]), pid);
    if (platform === "darwin") {
      return parseLsof(
        await io.run("lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"]),
      );
    }
    const inodes = new Set<string>();
    for (const fd of await io.readDir(`/proc/${pid}/fd`)) {
      const link = await io.readLink(`/proc/${pid}/fd/${fd}`).catch(() => "");
      const m = /^socket:\[(\d+)\]$/.exec(link);
      if (m?.[1] !== undefined) inodes.add(m[1]);
    }
    const ports: number[] = [];
    for (const table of ["tcp", "tcp6"]) {
      const text = await io.readText(`/proc/${pid}/net/${table}`).catch(() => "");
      for (const [inode, port] of parseProcNetTcp(text)) if (inodes.has(inode)) ports.push(port);
    }
    return unique(ports);
  } catch {
    return [];
  }
}
