import { describe, expect, it } from "vitest";
import { acceptKey, encodeFrame, FrameParser, OP, type Transport, WebSocketClient } from "./ws.js";

function rig() {
  const toServer: Buffer[] = [];
  let push: (b: Buffer) => void = () => {};
  let closeCb: () => void = () => {};
  let closed = false;
  const t: Transport = {
    write: (d) => void toServer.push(d),
    onData: (cb) => {
      push = cb;
    },
    onClose: (cb) => {
      closeCb = cb;
    },
    close: () => {
      closed = true;
      closeCb();
    },
  };
  const msgs: string[] = [];
  let closes = 0;
  const ws = new WebSocketClient(t, { onMessage: (m) => msgs.push(m), onClose: () => closes++ });
  const upgrade = (extra = "") => {
    const req = Buffer.concat(toServer).toString("latin1");
    const key = /Sec-WebSocket-Key: (\S+)/.exec(req)?.[1] ?? "";
    push(
      Buffer.from(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\nX-A: b\r\n\r\n`,
        "latin1",
      ),
    );
    if (extra) push(Buffer.from(extra, "latin1"));
  };
  return {
    ws,
    toServer,
    push: (b: Buffer) => push(b),
    upgrade,
    msgs,
    closes: () => closes,
    isClosed: () => closed,
  };
}

const text = (s: string, fin = true, op: number = OP.text) =>
  encodeFrame(op, Buffer.from(s), false, fin);

describe("websocket client", () => {
  it("upgrades with a GET and requires 101", async () => {
    const r = rig();
    const open = r.ws.open(1000);
    expect(Buffer.concat(r.toServer).toString()).toMatch(
      /^GET \/rpc HTTP\/1\.1\r\nHost: localhost\r\n/,
    );
    expect(Buffer.concat(r.toServer).toString()).toContain("Sec-WebSocket-Version: 13");
    r.upgrade();
    await open;

    const bad = rig();
    const p = bad.ws.open(1000);
    bad.push(Buffer.from("HTTP/1.1 403 Forbidden\r\n\r\n"));
    await expect(p).rejects.toThrow(/refused/);
    expect(bad.isClosed()).toBe(true);
  });

  it("masks client frames and reads server frames of every length form", async () => {
    const r = rig();
    const open = r.ws.open(1000);
    r.upgrade();
    await open;
    r.ws.send("hello");
    const frame = Buffer.concat(r.toServer).subarray(
      Buffer.concat(r.toServer).indexOf("\r\n\r\n") + 4,
    );
    expect((frame[1] ?? 0) & 0x80).toBe(0x80);
    const back = new FrameParser().push(frame);
    expect(back[0]?.payload.toString()).toBe("hello");

    const mid = "m".repeat(300);
    const big = "b".repeat(70_000);
    r.push(text("small"));
    r.push(text(mid));
    r.push(text(big));
    expect(r.msgs).toEqual(["small", mid, big]);
    expect(text(mid)[1]).toBe(126);
    expect(text(big)[1]).toBe(127);

    r.ws.send(big);
    const sent = Buffer.concat(r.toServer);
    const sentFrame = sent.subarray(sent.indexOf("\r\n\r\n") + 4);
    const parsed = new FrameParser().push(sentFrame);
    expect(parsed.at(-1)?.payload.length).toBe(70_000);
  });

  it("handles split bytes, fragments, ping and close", async () => {
    const r = rig();
    const open = r.ws.open(1000);
    r.upgrade();
    await open;
    const whole = text("split");
    r.push(whole.subarray(0, 3));
    r.push(whole.subarray(3));
    r.push(
      Buffer.concat([
        text("ab", false),
        text("cd", false, OP.continuation),
        text("ef", true, OP.continuation),
      ]),
    );
    expect(r.msgs).toEqual(["split", "abcdef"]);

    const before = r.toServer.length;
    r.push(encodeFrame(OP.ping, Buffer.from("xyz"), false));
    const pong = new FrameParser().push(r.toServer[before] as Buffer)[0];
    expect(pong?.opcode).toBe(OP.pong);
    expect(pong?.payload.toString()).toBe("xyz");

    r.push(encodeFrame(OP.close, Buffer.alloc(0), false));
    expect(r.closes()).toBe(1);
    expect(r.isClosed()).toBe(true);
    expect(() => r.ws.send("x")).toThrow();
  });

  it("accepts frames that arrive in the same chunk as the upgrade response", async () => {
    const r = rig();
    const open = r.ws.open(1000);
    r.upgrade(text("early").toString("latin1"));
    await open;
    expect(r.msgs).toEqual(["early"]);
  });
});
