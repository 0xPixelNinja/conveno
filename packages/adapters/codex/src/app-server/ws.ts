// A minimal WebSocket client (RFC 6455) over any byte transport: the Codex app-server control
// socket on POSIX, or the stdio of `codex app-server proxy` on Windows. Text frames only.

import { createHash, randomBytes } from "node:crypto";

/** A duplex byte stream. Tests inject an in-memory one. */
export interface Transport {
  write(data: Buffer): void;
  onData(cb: (data: Buffer) => void): void;
  /** Called once when the stream ends or fails. */
  onClose(cb: () => void): void;
  close(): void;
}

export interface Frame {
  fin: boolean;
  opcode: number;
  payload: Buffer;
}

export const OP = { continuation: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 } as const;

/** Largest single frame or message accepted. */
const MAX_PAYLOAD = 64 * 1024 * 1024;

/** One frame on the wire. Client frames are masked, server frames are not. */
export function encodeFrame(opcode: number, payload: Buffer, mask: boolean, fin = true): Buffer {
  const len = payload.length;
  let head: Buffer;
  if (len < 126) {
    head = Buffer.from([(fin ? 0x80 : 0) | opcode, len]);
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = (fin ? 0x80 : 0) | opcode;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = (fin ? 0x80 : 0) | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  if (!mask) return Buffer.concat([head, payload]);
  head[1] = (head[1] ?? 0) | 0x80;
  const key = randomBytes(4);
  const body = Buffer.alloc(len);
  for (let i = 0; i < len; i++) body[i] = (payload[i] ?? 0) ^ (key[i % 4] ?? 0);
  return Buffer.concat([head, key, body]);
}

/** Splits a byte stream into frames (unmasking masked ones). */
export class FrameParser {
  private buf: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): Frame[] {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    const out: Frame[] = [];
    for (;;) {
      const b = this.buf;
      if (b.length < 2) break;
      const b0 = b[0] ?? 0;
      const b1 = b[1] ?? 0;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (b.length < 4) break;
        len = b.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (b.length < 10) break;
        const big = b.readBigUInt64BE(2);
        if (big > BigInt(MAX_PAYLOAD)) throw new Error("websocket frame too large");
        len = Number(big);
        off = 10;
      }
      if (len > MAX_PAYLOAD) throw new Error("websocket frame too large");
      const keyAt = off;
      if (masked) off += 4;
      if (b.length < off + len) break;
      let payload = b.subarray(off, off + len);
      if (masked) {
        const un = Buffer.alloc(len);
        for (let i = 0; i < len; i++) un[i] = (payload[i] ?? 0) ^ (b[keyAt + (i % 4)] ?? 0);
        payload = un;
      } else {
        payload = Buffer.from(payload);
      }
      out.push({ fin: (b0 & 0x80) !== 0, opcode: b0 & 0x0f, payload });
      this.buf = b.subarray(off + len);
    }
    return out;
  }
}

export const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
export const acceptKey = (key: string): string =>
  createHash("sha1")
    .update(key + WS_GUID)
    .digest("base64");

export interface WsHandlers {
  onMessage(text: string): void;
  /** Once, when the connection ends for any reason. */
  onClose(err?: Error): void;
}

export class WebSocketClient {
  private upgraded = false;
  private closed = false;
  private head: Buffer = Buffer.alloc(0);
  private readonly parser = new FrameParser();
  private fragments: Buffer[] = [];
  private fragmentSize = 0;
  private fragmentOp = 0;
  private resolveOpen?: () => void;
  private rejectOpen?: (e: Error) => void;

  constructor(
    private readonly transport: Transport,
    private readonly handlers: WsHandlers,
  ) {
    transport.onData((d) => this.onData(d));
    transport.onClose(() => this.finish(new Error("connection closed")));
  }

  /** Sends the upgrade request and waits for `101`. */
  open(timeoutMs = 10_000): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.finish(new Error("websocket handshake timed out"));
      }, timeoutMs);
      timer.unref?.();
      this.resolveOpen = () => {
        clearTimeout(timer);
        resolve();
      };
      this.rejectOpen = (e) => {
        clearTimeout(timer);
        reject(e);
      };
      const key = randomBytes(16).toString("base64");
      const req =
        "GET /rpc HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`;
      try {
        this.transport.write(Buffer.from(req, "latin1"));
      } catch (e) {
        this.finish(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  send(text: string): void {
    if (this.closed || !this.upgraded) throw new Error("websocket is not open");
    this.transport.write(encodeFrame(OP.text, Buffer.from(text, "utf8"), true));
  }

  close(): void {
    if (this.closed) return;
    if (this.upgraded) {
      try {
        this.transport.write(encodeFrame(OP.close, Buffer.alloc(0), true));
      } catch {
        // already gone
      }
    }
    this.finish();
  }

  private finish(err?: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.rejectOpen?.(err ?? new Error("connection closed"));
    this.resolveOpen = undefined;
    this.rejectOpen = undefined;
    try {
      this.transport.close();
    } catch {
      // already gone
    }
    this.handlers.onClose(err);
  }

  private onData(data: Buffer): void {
    if (this.closed) return;
    try {
      let rest = data;
      if (!this.upgraded) {
        this.head = Buffer.concat([this.head, data]);
        const end = this.head.indexOf("\r\n\r\n");
        if (end < 0) {
          if (this.head.length > 64 * 1024) throw new Error("websocket upgrade response too long");
          return;
        }
        const status = this.head.subarray(0, end).toString("latin1").split("\r\n")[0] ?? "";
        if (!/^HTTP\/1\.[01] 101\b/.test(status)) {
          throw new Error(`websocket upgrade refused: ${status.slice(0, 80)}`);
        }
        rest = this.head.subarray(end + 4);
        this.head = Buffer.alloc(0);
        this.upgraded = true;
        const ok = this.resolveOpen;
        this.resolveOpen = undefined;
        this.rejectOpen = undefined;
        ok?.();
      }
      for (const f of this.parser.push(rest)) {
        if (this.closed) return;
        this.onFrame(f);
      }
    } catch (e) {
      this.finish(e instanceof Error ? e : new Error(String(e)));
    }
  }

  private onFrame(f: Frame): void {
    if (f.opcode === OP.ping) {
      this.transport.write(encodeFrame(OP.pong, f.payload, true));
      return;
    }
    if (f.opcode === OP.pong) return;
    if (f.opcode === OP.close) {
      try {
        this.transport.write(encodeFrame(OP.close, f.payload.subarray(0, 2), true));
      } catch {
        // already gone
      }
      this.finish();
      return;
    }
    if (f.opcode === OP.text || f.opcode === OP.binary) {
      this.fragments = [f.payload];
      this.fragmentSize = f.payload.length;
      this.fragmentOp = f.opcode;
    } else if (f.opcode === OP.continuation) {
      this.fragments.push(f.payload);
      this.fragmentSize += f.payload.length;
      if (this.fragmentSize > MAX_PAYLOAD) throw new Error("websocket message too large");
    } else {
      throw new Error(`unknown websocket opcode ${f.opcode}`);
    }
    if (!f.fin) return;
    const whole = Buffer.concat(this.fragments);
    this.fragments = [];
    this.fragmentSize = 0;
    if (this.fragmentOp === OP.text) this.handlers.onMessage(whole.toString("utf8"));
  }
}
