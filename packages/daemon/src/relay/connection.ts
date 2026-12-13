import { type DeviceIdentity, signRelayHello } from "@conveno/crypto";
import {
  type DeviceId,
  parseRelayFrame,
  RELAY_FRAME_VERSION,
  type RelayClientInfo,
  type RelayFrame,
} from "@conveno/protocol";

export type ConnectionState = "idle" | "connecting" | "ready" | "disconnected";

export interface ConnectionEvents {
  /** The relay accepted the hello. `online` are the account's other connected devices. */
  ready(online: DeviceId[]): void;
  /** Every frame after `ready` (envelope, presence, pair, error). */
  frame(frame: RelayFrame): void;
  /**
   * The connection went away or could not be made. `detail` is for people. With
   * `upgrade_required`, `minVersion` is the oldest version the relay accepts, when it said; with
   * `device_limit`, `maxDevices` is how many computers the plan links.
   */
  down(detail: string, code?: string, minVersion?: string, maxDevices?: number): void;
}

export interface ConnectionOptions {
  url: string;
  identity: DeviceIdentity;
  token: string;
  events: ConnectionEvents;
  /** Sent in `hello`, so the relay can tell a client that is too old. */
  client?: RelayClientInfo;
  /** One line for the daemon log, such as a frame of a relay version this client does not know. */
  log?: (line: string) => void;
  /**
   * Ping period (default 20 s); the relay answers `ping` with `pong` without waking up. A
   * connection that has heard no `pong` for two periods is treated as dead.
   */
  pingMs?: number;
  /** Replaced in tests. */
  fetchImpl?: typeof fetch;
}

const HANDSHAKE_TIMEOUT_MS = 15_000;
const DEFAULT_PING_MS = 20_000;

/** Why the relay closes a socket whose login was cut off: a reset of all computers, or a sign-out. */
const CUT_REASONS = new Set(["devices reset", "signed out"]);

/**
 * One WebSocket to the relay: challenge, signed hello, then frames. It does not reconnect by
 * itself; the hub decides when to try again. The access token goes in the Authorization header
 * of the upgrade request, never in the URL, so it does not end up in access logs.
 */
export class RelayConnection {
  private ws?: WebSocket;
  private pinger?: NodeJS.Timeout;
  private handshake?: NodeJS.Timeout;
  private stateValue: ConnectionState = "idle";
  private stopped = false;
  private explaining = false;
  private loggedVersion = false;
  private lastPong = 0;

  constructor(private readonly o: ConnectionOptions) {}

  get state(): ConnectionState {
    return this.stateValue;
  }

  start(): void {
    this.stateValue = "connecting";
    // Node's WebSocket (undici) accepts request headers as an extension of the standard API.
    const ws = new WebSocket(this.o.url, {
      headers: { Authorization: `Bearer ${this.o.token}` },
    } as unknown as string[]);
    this.ws = ws;
    this.handshake = setTimeout(
      () => this.fail("The relay did not answer in time."),
      HANDSHAKE_TIMEOUT_MS,
    );
    this.handshake.unref();
    ws.addEventListener("message", (e) => this.onMessage(e.data));
    ws.addEventListener("error", () => {
      // The upgrade failed or the socket broke. When nothing was received yet, ask the relay why
      // with a plain request (it checks the token before the upgrade).
      if (this.stateValue === "connecting") {
        this.explaining = true;
        void this.explainFailure();
      } else this.fail("The connection to the relay failed.");
    });
    ws.addEventListener("close", (e) => {
      if (this.explaining) return;
      const cut = e.code === 1008 && CUT_REASONS.has(e.reason);
      this.fail(
        `The relay closed the connection (${e.code} ${e.reason}).`,
        cut ? "unauthorized" : undefined,
      );
    });
  }

  /** Close for good; no `down` event. */
  stop(): void {
    this.stopped = true;
    this.cleanup();
  }

  /** Send a frame if the connection is ready. Returns false when it is not. */
  send(frame: RelayFrame): boolean {
    if (this.stateValue !== "ready" || !this.ws) return false;
    try {
      this.ws.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  private onMessage(data: unknown): void {
    if (this.stopped) return;
    if (data === "pong") {
      this.lastPong = Date.now();
      return;
    }
    if (typeof data !== "string") return;
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      return;
    }
    const v = (json as { v?: unknown } | null)?.v;
    if (typeof v === "number" && v !== RELAY_FRAME_VERSION) {
      // A relay that speaks a newer protocol. Say so once, and during the handshake give up the
      // way the relay's own `upgrade_required` does: this client cannot talk to it.
      if (!this.loggedVersion) {
        this.loggedVersion = true;
        this.o.log?.(
          `relay: dropped a frame of relay protocol version ${v}; this client speaks ${RELAY_FRAME_VERSION}`,
        );
      }
      if (this.stateValue === "connecting") {
        this.fail(
          "The relay speaks a newer protocol than this version of Conveno.",
          "upgrade_required",
        );
      }
      return;
    }
    const r = parseRelayFrame(json);
    if (!r.ok) return;
    const f = r.value;
    if (this.stateValue === "connecting") {
      if (f.t === "challenge") {
        const hello = signRelayHello(this.o.identity, f.nonce);
        this.ws?.send(JSON.stringify(this.o.client ? { ...hello, client: this.o.client } : hello));
      } else if (f.t === "ready") {
        if (this.handshake) clearTimeout(this.handshake);
        this.stateValue = "ready";
        const pingMs = this.o.pingMs ?? DEFAULT_PING_MS;
        this.lastPong = Date.now();
        this.pinger = setInterval(() => {
          // A connection can die without a close (a sleeping laptop, a dropped network): nothing
          // would say so, and sends would go nowhere.
          if (Date.now() - this.lastPong >= 2 * pingMs) {
            this.fail("The relay stopped answering.");
            return;
          }
          try {
            this.ws?.send("ping");
          } catch {
            // the close handler reports it
          }
        }, pingMs);
        this.pinger.unref();
        this.o.events.ready(f.online);
      } else if (f.t === "error") {
        this.fail(f.message, f.code, f.minVersion, f.maxDevices);
      }
      return;
    }
    this.o.events.frame(f);
  }

  private async explainFailure(): Promise<void> {
    const httpUrl = this.o.url.replace(/^ws/, "http");
    try {
      const res = await (this.o.fetchImpl ?? fetch)(httpUrl, {
        headers: { Authorization: `Bearer ${this.o.token}` },
        signal: AbortSignal.timeout(10_000),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: { code?: string; message?: string };
      };
      if (res.status === 401 || res.status === 403) {
        return this.fail(
          body.error?.message ?? "The relay refused the access token.",
          body.error?.code,
        );
      }
      this.fail(`The relay could not be reached (HTTP ${res.status}).`);
    } catch {
      this.fail("The relay could not be reached.");
    }
  }

  private fail(detail: string, code?: string, minVersion?: string, maxDevices?: number): void {
    if (this.stopped || this.stateValue === "disconnected") return;
    this.stateValue = "disconnected";
    this.cleanup();
    this.o.events.down(detail, code, minVersion, maxDevices);
  }

  private cleanup(): void {
    if (this.handshake) clearTimeout(this.handshake);
    if (this.pinger) clearInterval(this.pinger);
    try {
      this.ws?.close();
    } catch {
      // already closed
    }
  }
}
