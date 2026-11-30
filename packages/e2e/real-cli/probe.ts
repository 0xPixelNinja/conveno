// A scripted MCP client for the real-CLI check: it runs `conveno mcp --cli <cli>` over stdio and
// calls its tools, so the check can send a message to a session without spending a model call.
// Plain erasable TypeScript: run.mjs loads it through Node's type stripping, and the unit tests
// import it directly. MCP over stdio is one JSON-RPC message per line.

import { spawn } from "node:child_process";

export interface ProbeOptions {
  file: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string | undefined>;
  windowsVerbatimArguments?: boolean;
  /** Per request, in milliseconds. Default 30000. */
  timeoutMs?: number;
}

export interface ToolResult {
  text: string;
  isError: boolean;
}

export interface Probe {
  pid: number | undefined;
  call(name: string, args?: Record<string, unknown>): Promise<ToolResult>;
  close(): Promise<void>;
}

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export async function startProbe(o: ProbeOptions): Promise<Probe> {
  const timeoutMs = o.timeoutMs ?? 30_000;
  const child = spawn(o.file, o.args, {
    cwd: o.cwd,
    env: o.env as NodeJS.ProcessEnv | undefined,
    windowsVerbatimArguments: o.windowsVerbatimArguments,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let nextId = 1;
  let buffer = "";
  let stderr = "";
  let closed = false;
  const pending = new Map<number, Pending>();
  const failAll = (why: string) => {
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new Error(`${why}${stderr ? `. stderr: ${stderr.slice(0, 300)}` : ""}`));
      pending.delete(id);
    }
  };
  child.stderr.on("data", (d) => {
    stderr += String(d);
  });
  child.stdout.on("data", (d) => {
    buffer += String(d);
    for (;;) {
      const nl = buffer.indexOf("\n");
      if (nl < 0) break;
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line === "") continue;
      let msg: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof msg.id !== "number") continue;
      const p = pending.get(msg.id);
      if (!p) continue;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message ?? "MCP error"));
      else p.resolve(msg.result);
    }
  });
  const exited = new Promise<void>((resolve) => {
    child.on("close", () => {
      closed = true;
      failAll("the MCP server exited");
      resolve();
    });
    child.on("error", (e) => {
      closed = true;
      stderr += e.message;
      failAll("the MCP server could not start");
      resolve();
    });
  });
  const send = (msg: object) => {
    if (closed || !child.stdin.writable) throw new Error("the MCP server is not running");
    child.stdin.write(`${JSON.stringify(msg)}\n`);
  };
  const request = (method: string, params: object): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        send({ jsonrpc: "2.0", id, method, params });
      } catch (e) {
        pending.delete(id);
        clearTimeout(timer);
        reject(e as Error);
      }
    });

  const close = async (): Promise<void> => {
    if (!closed) {
      try {
        child.stdin.end();
      } catch {
        // Already closed.
      }
      const kill = setTimeout(() => child.kill("SIGKILL"), 5_000);
      await exited;
      clearTimeout(kill);
    }
  };

  try {
    await request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "conveno-real-cli-probe", version: "0.0.0" },
    });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
  } catch (e) {
    await close();
    throw e;
  }

  return {
    pid: child.pid,
    async call(name, args = {}) {
      const r = (await request("tools/call", { name, arguments: args })) as {
        content?: { type: string; text?: string }[];
        isError?: boolean;
      };
      return {
        text: (r.content ?? []).map((c) => c.text ?? "").join("\n"),
        isError: r.isError === true,
      };
    },
    close,
  };
}
