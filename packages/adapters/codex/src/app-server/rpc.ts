// JSON-RPC 2.0 over the WebSocket client. One message per text frame. Requests the server sends
// to us are never answered with anything but "method not found".

import { type Transport, WebSocketClient } from "./ws.js";

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "RpcError";
  }
}
export class RpcTimeoutError extends Error {
  constructor(method: string, ms: number) {
    super(`${method} timed out after ${ms} ms`);
    this.name = "RpcTimeoutError";
  }
}
export class RpcClosedError extends Error {
  constructor(message = "connection closed") {
    super(message);
    this.name = "RpcClosedError";
  }
}

export type NotificationHandler = (method: string, params: unknown) => void;

interface Pending {
  method: string;
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export class RpcClient {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly notifHandlers: NotificationHandler[] = [];
  private readonly closeHandlers: Array<() => void> = [];
  private closed = false;
  private ws!: WebSocketClient;

  /** Opens the WebSocket on `transport`. Rejects (and closes the transport) on failure. */
  static async connect(transport: Transport, timeoutMs = 10_000): Promise<RpcClient> {
    const rpc = new RpcClient();
    rpc.ws = new WebSocketClient(transport, {
      onMessage: (t) => rpc.onMessage(t),
      onClose: () => rpc.onClosed(),
    });
    await rpc.ws.open(timeoutMs);
    return rpc;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  request<T = unknown>(method: string, params: unknown, timeoutMs: number): Promise<T> {
    if (this.closed) return Promise.reject(new RpcClosedError());
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcTimeoutError(method, timeoutMs));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { method, resolve: resolve as (v: unknown) => void, reject, timer });
      try {
        this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new RpcClosedError(e instanceof Error ? e.message : undefined));
      }
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) return;
    const msg: Record<string, unknown> = { jsonrpc: "2.0", method };
    if (params !== undefined) msg.params = params;
    try {
      this.ws.send(JSON.stringify(msg));
    } catch {
      // the close handler reports it
    }
  }

  onNotification(h: NotificationHandler): void {
    this.notifHandlers.push(h);
  }

  onClose(h: () => void): void {
    if (this.closed) h();
    else this.closeHandlers.push(h);
  }

  close(): void {
    this.ws.close();
  }

  private onMessage(text: string): void {
    let msg: Record<string, unknown>;
    try {
      const v = JSON.parse(text);
      if (typeof v !== "object" || v === null || Array.isArray(v)) return;
      msg = v as Record<string, unknown>;
    } catch {
      return;
    }
    const hasId = msg.id !== undefined && msg.id !== null;
    if (typeof msg.method === "string") {
      if (hasId) {
        try {
          this.ws.send(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: -32601, message: "Method not found" },
            }),
          );
        } catch {
          // closing
        }
        return;
      }
      for (const h of [...this.notifHandlers]) {
        try {
          h(msg.method, msg.params);
        } catch {
          // a handler must not break the reader
        }
      }
      return;
    }
    if (typeof msg.id !== "number") return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    const err = msg.error as { code?: unknown; message?: unknown; data?: unknown } | undefined;
    if (err && typeof err === "object") {
      p.reject(
        new RpcError(
          typeof err.code === "number" ? err.code : -32000,
          typeof err.message === "string" ? err.message : "error",
          err.data,
        ),
      );
    } else {
      p.resolve(msg.result);
    }
  }

  private onClosed(): void {
    if (this.closed) return;
    this.closed = true;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new RpcClosedError());
    }
    this.pending.clear();
    for (const h of this.closeHandlers.splice(0)) {
      try {
        h();
      } catch {
        // ignore
      }
    }
  }
}
