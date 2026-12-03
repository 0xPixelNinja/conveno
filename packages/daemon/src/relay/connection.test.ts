// The relay client against a scripted socket: what it sends in hello and how it treats a relay
// that speaks another protocol version.
import { generateIdentity } from "@conveno/crypto";
import { newDeviceId } from "@conveno/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { RelayConnection } from "./connection.js";

const NONCE = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

/** A WebSocket that records what the client sends; the test plays the relay. */
class ScriptedSocket {
  static last?: ScriptedSocket;
  readonly sent: string[] = [];
  private readonly listeners = new Map<string, ((e: unknown) => void)[]>();
  constructor() {
    ScriptedSocket.last = this;
  }
  addEventListener(type: string, f: (e: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), f]);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {}
  receive(frame: object): void {
    for (const f of this.listeners.get("message") ?? []) f({ data: JSON.stringify(frame) });
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function start(client?: { name: string; version: string }) {
  vi.stubGlobal("WebSocket", ScriptedSocket);
  const down: { detail: string; code?: string; min?: string }[] = [];
  const logged: string[] = [];
  const conn = new RelayConnection({
    url: "wss://relay.test/v1/connect",
    identity: generateIdentity(newDeviceId()),
    token: "t",
    events: {
      ready: () => {},
      frame: () => {},
      down: (detail, code, min) => down.push({ detail, code, min }),
    },
    ...(client ? { client } : {}),
    log: (l) => logged.push(l),
  });
  conn.start();
  const ws = ScriptedSocket.last as ScriptedSocket;
  return { conn, ws, down, logged };
}

it("sends its client version in hello, and a hello without one when it has none", () => {
  const a = start({ name: "conveno-cli", version: "0.2.0" });
  a.ws.receive({ t: "challenge", v: 1, nonce: NONCE });
  expect(JSON.parse(a.ws.sent[0] ?? "{}").client).toEqual({
    name: "conveno-cli",
    version: "0.2.0",
  });
  a.conn.stop();
  const b = start();
  b.ws.receive({ t: "challenge", v: 1, nonce: NONCE });
  expect(Object.keys(JSON.parse(b.ws.sent[0] ?? "{}"))).toEqual([
    "t",
    "v",
    "deviceId",
    "signingKey",
    "sig",
  ]);
  b.conn.stop();
});

it("treats a newer protocol version during the handshake as upgrade_required, and logs it once", () => {
  const c = start({ name: "conveno-cli", version: "0.2.0" });
  c.ws.receive({ t: "challenge", v: 2, nonce: NONCE });
  c.ws.receive({ t: "challenge", v: 2, nonce: NONCE });
  expect(c.ws.sent).toEqual([]);
  expect(c.down).toHaveLength(1);
  expect(c.down[0]?.code).toBe("upgrade_required");
  expect(c.logged).toHaveLength(1);
  expect(c.logged[0]).toContain("version 2");
});

it("passes the relay's upgrade_required and its minimum version on", () => {
  const c = start();
  c.ws.receive({ t: "challenge", v: 1, nonce: NONCE });
  c.ws.receive({ t: "error", code: "upgrade_required", message: "too old", minVersion: "0.3.0" });
  expect(c.down).toEqual([{ detail: "too old", code: "upgrade_required", min: "0.3.0" }]);
});
