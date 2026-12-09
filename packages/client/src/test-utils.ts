import { rmSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clientProof, daemonProof, newAuthNonce, proofsMatch } from "@conveno/core";
import {
  createLineDecoder,
  encodeFrame,
  makeError,
  makeEventNotification,
  makeResult,
  newDeviceId,
  newMessageId,
  newSessionId,
  PROTOCOL_VERSION,
  RpcErrorCode,
} from "@conveno/protocol";

export const TOKEN = "test-token-123";
const NOW = "2026-11-27T09:30:00.000Z";

export const sessionFixture = (overrides: Record<string, unknown> = {}) => ({
  id: newSessionId(),
  name: "claude@repo-1",
  cli: "claude",
  deviceId: newDeviceId(),
  cwd: "/home/u/repo",
  status: "idle",
  deliveryTier: "inbox",
  spawnDepth: 0,
  startedAt: NOW,
  lastSeenAt: NOW,
  ...overrides,
});

export interface FakeServer {
  socketPath: string;
  dataDir: string;
  hellos: unknown[];
  /** Everything every client sent, as raw lines, to check the token never appears. */
  raw: string[];
  /** Params of every events.subscribe received. */
  subscribes: Record<string, unknown>[];
  /** Answer hello with a proof made from the wrong token, like a squatter on the socket. */
  impostor: boolean;
  /** Stop listening and drop every connection; the socket path stays reusable. */
  stop(): Promise<void>;
  /** Listen again on the same socket path with the same token. */
  start(): Promise<void>;
  /** Methods the server stays silent on, to exercise timeouts. */
  ignore: Set<string>;
  close(): Promise<void>;
}

const tempDirs = new Set<string>();

export async function tempDataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "conveno-client-"));
  tempDirs.add(dir);
  return dir;
}

/**
 * Remove every folder `tempDataDir` made. Call it after the servers and clients are closed; on
 * Windows a folder with an open file cannot be removed, so it retries before giving up.
 */
export function removeTempDirs(): void {
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // A leftover temp folder must not fail the test run.
    }
  }
  tempDirs.clear();
}

/** Endpoint for this platform: a named pipe on win32, a short unix socket path elsewhere. */
export function tempSocketPath(dir: string, tag = "s"): string {
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\conveno-test-${tag}-${Math.random().toString(36).slice(2)}`;
  }
  return join(dir, `${tag}.sock`);
}

/** Minimal NDJSON daemon: mutual handshake, session.list, session.heartbeat, one event, a few error cases. */
export async function startFakeServer(): Promise<FakeServer> {
  const dir = await tempDataDir();
  const socketPath = tempSocketPath(dir);
  await writeFile(join(dir, "daemon.token"), `${TOKEN}\n`);
  const sockets = new Set<Socket>();
  let server: Server | undefined;
  const state: FakeServer = {
    socketPath,
    dataDir: dir,
    hellos: [],
    raw: [],
    subscribes: [],
    impostor: false,
    ignore: new Set(),
    stop: () =>
      new Promise((resolve) => {
        for (const s of sockets) s.destroy();
        if (!server) return resolve();
        const s = server;
        server = undefined;
        s.close(() => resolve());
      }),
    start: async () => {
      const srv = createServer(onConnection);
      server = srv;
      await new Promise<void>((resolve, reject) => {
        srv.once("error", reject);
        srv.listen(socketPath, () => resolve());
      });
    },
    close: () => state.stop(),
  };

  function onConnection(socket: Socket): void {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    const decoder = createLineDecoder();
    const challenge = newAuthNonce();
    let helloDone = false;
    let authed = false;
    const send = (o: unknown) => socket.write(encodeFrame(o));
    socket.on("data", (chunk) => {
      state.raw.push(chunk.toString());
      for (const r of decoder.push(chunk)) {
        if (!r.ok) continue;
        const req = r.value as { id: number; method: string; params: Record<string, unknown> };
        if (state.ignore.has(req.method)) continue;
        if (req.method === "hello") {
          state.hellos.push(req.params);
          helloDone = true;
          const proof = daemonProof(
            state.impostor ? "not the token" : TOKEN,
            String(req.params.nonce),
          );
          send(
            makeResult(req.id, {
              protocolVersion: PROTOCOL_VERSION,
              daemonVersion: "0.0.0",
              proof,
              challenge,
            }),
          );
        } else if (req.method === "auth") {
          if (helloDone && proofsMatch(String(req.params.proof), clientProof(TOKEN, challenge))) {
            authed = true;
            send(makeResult(req.id, { ok: true }));
          } else {
            send(makeError(req.id, RpcErrorCode.Unauthorized, "Invalid proof."));
          }
        } else if (!authed) {
          send(makeError(req.id, RpcErrorCode.Unauthorized, "Finish the handshake first."));
        } else if (req.method === "session.list") {
          send(makeResult(req.id, { sessions: [sessionFixture()] }));
        } else if (req.method === "message.send") {
          // Delivered to whatever name was asked for: a local one, `<computer>:<name>` or `you`.
          const to = String(req.params.to);
          send(
            makeResult(req.id, {
              message: {
                id: newMessageId(),
                kind: "text",
                body: req.params.body,
                from: req.params.sessionId,
                to,
                urgent: false,
                createdAt: NOW,
              },
              delivery: "inbox",
              deliveredTo: { id: newSessionId(), name: to },
            }),
          );
        } else if (req.method === "session.heartbeat") {
          send(makeResult(req.id, { lastSeenAt: NOW }));
        } else if (req.method === "helper.stop") {
          send(
            makeError(
              req.id,
              RpcErrorCode.PermissionRequired,
              "planner isn't a helper you started. The user can stop it in Conveno.",
            ),
          );
        } else if (req.method === "devices.revoke") {
          send(
            makeError(req.id, RpcErrorCode.Conflict, "The device list changed.", {
              reason: "list_conflict",
            }),
          );
        } else if (req.method === "session.unregister") {
          send(makeResult(req.id, { ok: "not-true" }));
        } else if (req.method === "events.subscribe") {
          state.subscribes.push(req.params);
          send(makeResult(req.id, { subscribed: ["session.updated"] }));
          send(
            makeEventNotification({
              event: "needs.answered",
              data: {
                sessionId: newSessionId(),
                id: "q-1",
                answer: { optionId: "yes" },
                via: "box",
              },
            }),
          );
        } else {
          send(makeError(req.id, RpcErrorCode.MethodNotFound, `Method not found: ${req.method}`));
        }
      }
    });
  }

  await state.start();
  return state;
}
