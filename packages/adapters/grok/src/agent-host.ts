import { readFile } from "node:fs/promises";
import http2 from "node:http2";
import { createConnection } from "node:net";
import { join } from "node:path";

/**
 * Grok Build 2 runs one agent host per window, on a Unix socket only its user can open. Its
 * `agent.v1.AgentHostService` takes a message into any session it holds, so Conveno can start a
 * turn in a window that is idle, even one the person has not typed in yet (checked live on 2.0.15).
 * The service is Grok's internal API, not a documented one: it is used on Grok 2 from
 * `AGENT_HOST_MIN_VERSION` only, and any failure means "use the watcher instead".
 */

/** The first Grok Build version whose agent host was checked. Grok 1.x has no agent host. */
export const AGENT_HOST_MIN_VERSION = "2.0.15";

/** `X.Y.Z` as numbers, or null. A suffix (`-beta.1`) is ignored. */
function triple(version: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/**
 * True for Grok Build 2 at `AGENT_HOST_MIN_VERSION` or later. An unknown version is false: the
 * caller decides what to do when it cannot read one.
 */
export function agentHostSupported(version: string | undefined): boolean {
  const v = version === undefined ? null : triple(version);
  const min = triple(AGENT_HOST_MIN_VERSION);
  if (v === null || min === null || v[0] !== min[0]) return false;
  return v[1] > min[1] || (v[1] === min[1] && v[2] >= min[2]);
}

/** A Grok session id is a UUID; it becomes a file name and a JSON field, so keep it plain. */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** Where the window's lease file is: `$GROK_HOME/agent-host/session-leases/<id>.lock`. */
export const leasePath = (grokHome: string, sessionId: string): string =>
  join(grokHome, "agent-host", "session-leases", `${sessionId}.lock`);

/** What the lease file says: the window's process, the agent host's socket and the host's pid. */
export interface Lease {
  /** The Grok window (pager) process. It exits with the window. */
  windowPid: number;
  /** Absolute path of the agent host's Unix socket. */
  socket: string;
  hostPid?: number;
}

/**
 * The lease of a session: five lines, the window's pid, the socket path, the host's pid, then two
 * more. Undefined when the file is missing or does not look like one (an older Grok, or a session
 * that ended).
 */
export async function readLease(grokHome: string, sessionId: string): Promise<Lease | undefined> {
  if (!SAFE_ID.test(sessionId)) return undefined;
  let raw: string;
  try {
    raw = await readFile(leasePath(grokHome, sessionId), "utf8");
  } catch {
    return undefined;
  }
  const lines = raw.split(/\r?\n/);
  const windowPid = Number(lines[0]);
  const socket = (lines[1] ?? "").trim();
  const hostPid = Number(lines[2]);
  if (!Number.isInteger(windowPid) || windowPid <= 0) return undefined;
  // A socket path is absolute and has no control characters; anything else is not a Unix socket.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
  if (!socket.startsWith("/") || /[\u0000-\u001f]/.test(socket)) return undefined;
  return {
    windowPid,
    socket,
    ...(Number.isInteger(hostPid) && hostPid > 0 ? { hostPid } : {}),
  };
}

/**
 * Why a call did not work. `unreachable`: no socket, or nothing answered on it (the window or its
 * host is gone). `timeout`: it was sent and no answer came, so it may have been taken.
 * `rejected`: the host answered with an error (an unknown session, or a changed API).
 */
export class AgentHostError extends Error {
  constructor(
    readonly kind: "unreachable" | "timeout" | "rejected",
    message: string,
  ) {
    super(message);
    this.name = "AgentHostError";
  }
}

const SERVICE = "/agent.v1.AgentHostService/";
/** One call's time limit. A local socket answers within milliseconds; this only ends a hang. */
export const CALL_TIMEOUT_MS = 15_000;

/**
 * One Connect call (JSON over HTTP/2, prior knowledge) on the host's Unix socket. HTTP/1.1 is
 * refused by the host. Resolves the parsed reply; throws `AgentHostError`.
 */
export function call(
  socket: string,
  method: string,
  body: Record<string, unknown>,
  timeoutMs: number = CALL_TIMEOUT_MS,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const session = http2.connect("http://localhost", {
      createConnection: () => createConnection(socket),
    });
    const finish = (err: AgentHostError | null, value?: Record<string, unknown>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      session.destroy();
      if (err) reject(err);
      else resolve(value ?? {});
    };
    const timer = setTimeout(
      () => finish(new AgentHostError("timeout", `${method} did not answer in time`)),
      timeoutMs,
    );
    // Before any answer a broken connection means nothing was sent; the caller treats it as gone.
    session.on("error", (e) => finish(new AgentHostError("unreachable", e.message)));
    session.on("close", () => finish(new AgentHostError("unreachable", "connection closed")));
    const req = session.request({
      ":method": "POST",
      ":path": `${SERVICE}${method}`,
      "content-type": "application/json",
    });
    let status = 0;
    let data = "";
    req.setEncoding("utf8");
    req.on("response", (h) => {
      status = Number(h[":status"]);
    });
    req.on("data", (c: string) => {
      data += c;
    });
    req.on("error", (e) => finish(new AgentHostError("unreachable", e.message)));
    req.on("end", () => {
      let parsed: unknown;
      try {
        parsed = data === "" ? {} : JSON.parse(data);
      } catch {
        return finish(
          new AgentHostError("rejected", `${method} answered something else than JSON`),
        );
      }
      const obj =
        parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : {};
      if (status !== 200) {
        const code = typeof obj.code === "string" ? obj.code : String(status);
        return finish(new AgentHostError("rejected", `${method} was refused (${code})`));
      }
      finish(null, obj);
    });
    req.end(JSON.stringify(body));
  });
}

/**
 * Start a turn in `sessionId` with `text` as the user's message. The host queues it behind a turn
 * that is running. Returns the turn's id. A turn started this way fires no `UserPromptSubmit` or
 * `Stop` hook (checked live on 2.0.15), so the caller follows it with `sessionStatus`.
 */
export async function sendMessage(
  socket: string,
  sessionId: string,
  text: string,
  timeoutMs?: number,
): Promise<{ turnId?: string }> {
  const r = await call(socket, "SendMessage", { sessionId, text }, timeoutMs);
  return typeof r.turnId === "string" ? { turnId: r.turnId } : {};
}

/** What a session is doing: `idle`, `busy` (a turn runs or waits for the person) or `missing`. */
export type HostStatus = "idle" | "busy" | "missing";

const STATUS_IDLE = "AGENT_HOST_SESSION_STATUS_IDLE";

/**
 * The state of one session from `ListSessions`. `missing` when the host does not list it. Any
 * status that is not idle (RUNNING, AWAITING_INPUT, ...) counts as busy: a turn that waits for the
 * person has not ended.
 */
export async function sessionStatus(
  socket: string,
  sessionId: string,
  timeoutMs?: number,
): Promise<HostStatus> {
  const r = await call(socket, "ListSessions", { allWorkspaces: true, sessionId }, timeoutMs);
  const list = Array.isArray(r.sessions) ? r.sessions : [];
  const row = list.find(
    (s): s is Record<string, unknown> =>
      s !== null && typeof s === "object" && (s as Record<string, unknown>).sessionId === sessionId,
  );
  if (!row) return "missing";
  return row.status === STATUS_IDLE ? "idle" : "busy";
}
