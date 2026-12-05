// Runs the built relay under plain workerd with self-host/workerd.capnp, the way a self-hosted
// server does, and checks that devices connect, envelopes route and the device list survives a
// restart on local disk.
import { type ChildProcess, spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  appendAdd,
  type ChainEntry,
  createChain,
  type DeviceIdentity,
  generateIdentity,
  publicRecord,
  sealEnvelope,
  signRelayHello,
} from "@conveno/crypto";
import { newDeviceId, newMessageId, parseRelayFrame, type RelayFrame } from "@conveno/protocol";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ISSUER = "https://accounts.test";
/** The workerd binary that miniflare also uses. */
const workerd: string = createRequire(import.meta.url)("workerd").default;
const relayDir = fileURLToPath(new URL("..", import.meta.url));
let dir: string;
let jwks: Server;
let proc: ChildProcess | undefined;
let port = 0;
let signKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];

beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  signKey = privateKey;
  const keys = [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "EdDSA", use: "sig" }];
  jwks = createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ keys }));
  });
  await new Promise<void>((r) => jwks.listen(0, "127.0.0.1", r));
  dir = mkdtempSync(join(tmpdir(), "conveno-relay-workerd-"));
  port = 20_000 + Math.floor(Math.random() * 20_000);
  // The example config, with the test's port and the local JWKS server allowed.
  let config = readFileSync(join(relayDir, "self-host/workerd.capnp"), "utf8");
  for (const [from, to] of [
    ['address = "127.0.0.1:8787"', `address = "127.0.0.1:${port}"`],
    ['allow = ["public"]', 'allow = ["public", "local"]'],
    ['embed "../dist/index.js"', 'embed "index.js"'],
  ] as const) {
    if (!config.includes(from)) throw new Error(`workerd.capnp no longer has ${from}`);
    config = config.replace(from, to);
  }
  writeFileSync(join(dir, "workerd.capnp"), config);
  copyFileSync(join(relayDir, "dist/index.js"), join(dir, "index.js"));
}, 60_000);

afterAll(async () => {
  await stop();
  jwks?.close();
  rmSync(dir, { recursive: true, force: true });
});

async function start(): Promise<void> {
  proc = spawn(workerd, ["serve", join(dir, "workerd.capnp"), `--directory-path=data=${dir}`], {
    env: {
      ...process.env,
      ACCOUNT_JWKS_URL: `http://127.0.0.1:${(jwks.address() as AddressInfo).port}/jwks`,
      ACCOUNT_ISSUER: ISSUER,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("workerd did not start");
}

async function stop(): Promise<void> {
  const p = proc;
  proc = undefined;
  if (!p || p.exitCode !== null) return;
  const exited = new Promise((r) => p.once("exit", r));
  p.kill();
  await exited;
}

const token = (sub: string, did: string) =>
  new SignJWT({ plan: "pro", did, rep: 0 })
    .setProtectedHeader({ alg: "EdDSA", kid: "k1" })
    .setSubject(sub)
    .setIssuer(ISSUER)
    .setAudience("conveno")
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(signKey);

/** A connected device, past the hello. `next` waits for the next frame of a type. */
async function connect(id: DeviceIdentity, sub: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/connect`, {
    headers: { Authorization: `Bearer ${await token(sub, id.deviceId)}` },
  } as unknown as string[]);
  const frames: RelayFrame[] = [];
  const waiters: (() => void)[] = [];
  ws.addEventListener("message", (e) => {
    const r = parseRelayFrame(JSON.parse(String(e.data)));
    if (r.ok) frames.push(r.value);
    for (const w of waiters.splice(0)) w();
  });
  const next = async <T extends RelayFrame["t"]>(t: T): Promise<Extract<RelayFrame, { t: T }>> => {
    for (let i = 0; i < 50; i++) {
      const at = frames.findIndex((f) => f.t === t);
      if (at >= 0) return frames.splice(at, 1)[0] as Extract<RelayFrame, { t: T }>;
      await new Promise<void>((r) => {
        waiters.push(r);
        setTimeout(r, 100);
      });
    }
    throw new Error(`timed out waiting for ${t}`);
  };
  ws.send(JSON.stringify(signRelayHello(id, (await next("challenge")).nonce)));
  await next("ready");
  const list = await next("list");
  return { ws, next, list };
}

describe("self-hosted with workerd", () => {
  it("connects devices, routes an envelope and keeps the list across a restart", async () => {
    await start();
    const a = generateIdentity(newDeviceId());
    const b = generateIdentity(newDeviceId());
    let chain: ChainEntry[] = createChain(a, publicRecord(a, "a"), Date.now());
    chain = appendAdd(chain, a, publicRecord(b, "b"), Date.now());
    const ca = await connect(a, "user-1");
    ca.ws.send(JSON.stringify({ t: "list", v: 1, chain }));
    expect((await ca.next("list")).chain).toEqual(chain);
    const cb = await connect(b, "user-1");
    expect(cb.list.chain).toEqual(chain);
    const env = sealEnvelope({
      sender: a,
      recipient: publicRecord(b, "b"),
      id: newMessageId(),
      plaintext: new TextEncoder().encode("hi"),
      ts: Date.now(),
      list: { head: "ab".repeat(32), length: 1 },
    });
    ca.ws.send(JSON.stringify(env));
    expect((await cb.next("envelope")).id).toBe(env.id);
    ca.ws.close();
    cb.ws.close();
    await stop();

    await start();
    const again = await connect(a, "user-1");
    expect(again.list.chain).toEqual(chain);
    again.ws.close();
  }, 60_000);
});
