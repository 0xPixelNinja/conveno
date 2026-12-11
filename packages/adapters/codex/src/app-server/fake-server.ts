// Test helper: the server side of the Codex app-server protocol over an in-memory byte pair.

import { acceptKey, encodeFrame, type Frame, FrameParser, OP, type Transport } from "./ws.js";

type Json = Record<string, unknown>;
export type Handler = (params: Json) => unknown;

export class FakeServerError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}
/** Return from a handler to leave the request unanswered. */
export const HANG = Symbol("hang");

export interface RecordedRequest {
  method: string;
  params: Json;
}

class Session {
  readonly parser = new FrameParser();
  head = Buffer.alloc(0);
  upgraded = false;
  fragments: Buffer[] = [];
  closed = false;
  readonly replies: Json[] = [];
  readonly pongs: Buffer[] = [];
  constructor(
    readonly server: FakeServer,
    private readonly toClient: (b: Buffer) => void,
    private readonly dropClient: () => void,
  ) {}

  write(b: Buffer) {
    if (!this.closed) this.toClient(b);
  }
  sendJson(v: unknown) {
    this.write(encodeFrame(OP.text, Buffer.from(JSON.stringify(v)), false));
  }
  drop() {
    if (this.closed) return;
    this.closed = true;
    this.dropClient();
  }

  onBytes(data: Buffer) {
    if (this.closed) return;
    let rest = data;
    if (!this.upgraded) {
      this.head = Buffer.concat([this.head, data]);
      const end = this.head.indexOf("\r\n\r\n");
      if (end < 0) return;
      const text = this.head.subarray(0, end).toString("latin1");
      const key = /sec-websocket-key:\s*(\S+)/i.exec(text)?.[1] ?? "";
      this.write(
        Buffer.from(
          `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\nX-Extra: 1\r\n\r\n`,
          "latin1",
        ),
      );
      this.upgraded = true;
      rest = this.head.subarray(end + 4);
    }
    for (const f of this.parser.push(rest)) this.onFrame(f);
  }

  private onFrame(f: Frame) {
    if (f.opcode === OP.ping) return this.write(encodeFrame(OP.pong, f.payload, false));
    if (f.opcode === OP.pong) return void this.pongs.push(f.payload);
    if (f.opcode === OP.close) return this.drop();
    if (f.opcode === OP.text) this.fragments = [f.payload];
    else if (f.opcode === OP.continuation) this.fragments.push(f.payload);
    if (!f.fin) return;
    const msg = JSON.parse(Buffer.concat(this.fragments).toString("utf8")) as Json;
    this.server.onMessage(this, msg);
  }
}

export class FakeServer {
  readonly requests: RecordedRequest[] = [];
  readonly notifications: RecordedRequest[] = [];
  readonly sessions: Session[] = [];
  readonly handlers = new Map<string, Handler>();
  /** Thread id to status, for `thread/loaded/list` and `thread/read`. */
  readonly threads = new Map<string, Json>();
  /** Thread id to extra `thread/read` fields (cwd, originator, ...). */
  readonly info = new Map<string, Json>();
  /** Thread id to turns (newest first), for `thread/turns/list`. */
  readonly turns = new Map<string, Json[]>();
  /** Fail the next connect(): the daemon is not there. */
  down = false;
  connectCount = 0;

  constructor() {
    this.handlers.set("initialize", () => ({ userAgent: "fake" }));
    this.handlers.set("thread/loaded/list", () => ({
      data: [...this.threads.keys()],
      nextCursor: null,
    }));
    this.handlers.set("thread/read", (p) => {
      const id = String(p.threadId);
      const status = this.threads.get(id);
      if (!status) throw new FakeServerError(-32600, `thread not found: ${id}`);
      return { thread: { id, status, ...(this.info.get(id) ?? {}) } };
    });
    this.handlers.set("thread/turns/list", (p) => ({
      data: this.turns.get(String(p.threadId)) ?? [],
    }));
    this.handlers.set("turn/start", (p) => ({ turn: { id: "t1", p } }));
    this.handlers.set("thread/queue/add", (p) => ({ queuedSubmission: { id: "q1", p } }));
  }

  /** The client end. Resolves to undefined while `down`. */
  connect = async (): Promise<Transport | undefined> => {
    if (this.down) return undefined;
    this.connectCount++;
    let onData: (b: Buffer) => void = () => {};
    let onClose: () => void = () => {};
    let clientClosed = false;
    const fireClose = () => {
      if (clientClosed) return;
      clientClosed = true;
      onClose();
    };
    const session = new Session(
      this,
      (b) => queueMicrotask(() => !clientClosed && onData(b)),
      fireClose,
    );
    this.sessions.push(session);
    return {
      write: (d) => queueMicrotask(() => session.onBytes(d)),
      onData: (cb) => {
        onData = cb;
      },
      onClose: (cb) => {
        onClose = cb;
      },
      close: () => {
        session.closed = true;
        fireClose();
      },
    };
  };

  get live(): Session[] {
    return this.sessions.filter((s) => !s.closed);
  }
  methods(): string[] {
    return this.requests.map((r) => r.method);
  }
  push(method: string, params: Json) {
    for (const s of this.live) s.sendJson({ jsonrpc: "2.0", method, params });
  }
  /** A request from the server to the client. */
  serverRequest(id: number, method: string) {
    for (const s of this.live) s.sendJson({ jsonrpc: "2.0", id, method, params: {} });
  }
  dropAll() {
    for (const s of this.live) s.drop();
  }

  onMessage(s: Session, msg: Json) {
    if (typeof msg.method !== "string") {
      s.replies.push(msg);
      return;
    }
    const params = (msg.params ?? {}) as Json;
    if (msg.id === undefined) {
      this.notifications.push({ method: msg.method, params });
      return;
    }
    this.requests.push({ method: msg.method, params });
    const h = this.handlers.get(msg.method);
    try {
      if (!h) throw new FakeServerError(-32601, `Method not found: ${msg.method}`);
      const result = h(params);
      if (result === HANG) return;
      s.sendJson({ jsonrpc: "2.0", id: msg.id, result });
    } catch (e) {
      const code = e instanceof FakeServerError ? e.code : -32603;
      s.sendJson({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code, message: e instanceof Error ? e.message : String(e) },
      });
    }
  }
}
