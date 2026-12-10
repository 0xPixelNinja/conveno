// The default ways to reach the Codex app-server control socket.

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import net from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { findOnPath, planProgram } from "@conveno/core";
import type { Transport } from "./ws.js";

export interface ConnectEnv {
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  home: string;
}

export const defaultConnectEnv = (): ConnectEnv => ({
  env: process.env,
  platform: process.platform,
  home: homedir(),
});

/** `$CODEX_HOME/app-server-control/app-server-control.sock`. */
function controlSocketPath(c: ConnectEnv): string {
  const codexHome = c.env.CODEX_HOME?.trim() || join(c.home, ".codex");
  return join(codexHome, "app-server-control", "app-server-control.sock");
}

/** A unix socket path must fit the OS limit: 107 bytes on Linux, 103 on macOS. */
const SOCKET_PATH_MAX = (c: ConnectEnv): number => (c.platform === "darwin" ? 103 : 107);

export class SocketPathTooLongError extends Error {
  constructor() {
    super("Codex's folder path is too long for Conveno to reach its background server");
  }
}

function fromSocket(sock: net.Socket): Transport {
  let closeCb: (() => void) | undefined;
  let done = false;
  const fire = () => {
    if (done) return;
    done = true;
    closeCb?.();
  };
  sock.on("close", fire);
  sock.on("error", () => {
    sock.destroy();
    fire();
  });
  sock.unref();
  return {
    write: (d) => void sock.write(d),
    onData: (cb) => void sock.on("data", cb),
    onClose: (cb) => {
      closeCb = cb;
      if (done) cb();
    },
    close: () => sock.destroy(),
  };
}

function fromChild(child: ChildProcess): Transport {
  let closeCb: (() => void) | undefined;
  let done = false;
  const fire = () => {
    if (done) return;
    done = true;
    closeCb?.();
  };
  child.on("exit", fire);
  child.on("error", fire);
  child.stdin?.on("error", () => {});
  child.stdout?.on("close", fire);
  child.unref();
  (child.stdout as unknown as { unref?: () => void } | null)?.unref?.();
  (child.stdin as unknown as { unref?: () => void } | null)?.unref?.();
  return {
    write: (d) => void child.stdin?.write(d),
    onData: (cb) => void child.stdout?.on("data", cb),
    onClose: (cb) => {
      closeCb = cb;
      if (done) cb();
    },
    close: () => {
      try {
        child.stdin?.destroy();
        child.kill();
      } catch {
        // already gone
      }
    },
  };
}

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};
const readText = (p: string): string | undefined => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return undefined;
  }
};

/**
 * POSIX: the control socket, when its file exists. Windows: `codex app-server proxy`, which relays
 * bytes between its stdio and the socket. `undefined`: nothing to connect to.
 */
export async function connectDefault(c: ConnectEnv): Promise<Transport | undefined> {
  if (c.platform === "win32") {
    const program = findOnPath("codex", c.env, c.platform);
    if (!program) return undefined;
    const plan = planProgram(program, ["app-server", "proxy"], {
      platform: c.platform,
      env: c.env,
      io: { isFile, readFile: readText },
    });
    const child = spawn(plan.file, plan.args, {
      env: { ...c.env } as NodeJS.ProcessEnv,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
      ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    return fromChild(child);
  }
  const path = controlSocketPath(c);
  if (Buffer.byteLength(path) > SOCKET_PATH_MAX(c)) throw new SocketPathTooLongError();
  if (!existsSync(path)) return undefined;
  return new Promise<Transport>((resolve, reject) => {
    const sock = net.connect(path);
    sock.once("error", reject);
    sock.once("connect", () => {
      sock.off("error", reject);
      resolve(fromSocket(sock));
    });
  });
}
