import { open, readdir, readFile } from "node:fs/promises";
import http2 from "node:http2";
import { createConnection } from "node:net";
import { join } from "node:path";

/**
 * Grok Build 2 runs one agent host per window, on a Unix socket (a named pipe on Windows) only its
 * user can open. Its `agent.v1.AgentHostService` takes a message into any session it holds, so
 * Conveno can start a turn in a window that is idle, even one the person has not typed in yet
 * (checked live on 2.0.15).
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
  /** The agent host's Unix socket, or its named pipe (`\\.\pipe\<name>`) on Windows. */
  socket: string;
  hostPid?: number;
}

/** A pipe name as Windows Grok writes it in the file the lease names (`grok-agent-host-<hex> <pid>`). */
const PIPE_FILE = /^([A-Za-z0-9][A-Za-z0-9_.-]{0,200})(?:\s+\d+)?\s*$/;

/**
 * The lease of a session: the window's pid, the socket path, the host's pid, then more lines.
 * On Windows the second line is a file that names the host's pipe (checked live on 2.0.15).
 * Undefined when the file is missing or does not look like one (an older Grok, or a session that
 * ended).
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
  // An absolute path with no control characters; anything else is not Grok's.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
  if (!/^(\/|[A-Za-z]:[\\/])/.test(socket) || /[\u0000-\u001f]/.test(socket)) return undefined;
  // A Unix socket cannot be read as a file; a file that names a pipe can.
  const pipe = PIPE_FILE.exec(await readFile(socket, "utf8").catch(() => ""))?.[1];
  if (pipe === undefined && !socket.startsWith("/")) return undefined;
  return {
    windowPid,
    socket: pipe === undefined ? socket : `\\\\.\\pipe\\${pipe}`,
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
 * One Connect call (JSON over HTTP/2, prior knowledge) on the host's Unix socket or named pipe.
 * HTTP/1.1 is refused by the host. Resolves the parsed reply; throws `AgentHostError`.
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

/** The session's `ListSessions` row, or undefined when the host does not list it. */
async function sessionRow(
  socket: string,
  sessionId: string,
  timeoutMs?: number,
): Promise<Record<string, unknown> | undefined> {
  const r = await call(socket, "ListSessions", { allWorkspaces: true, sessionId }, timeoutMs);
  return (Array.isArray(r.sessions) ? r.sessions : []).find(
    (s): s is Record<string, unknown> =>
      s !== null && typeof s === "object" && (s as Record<string, unknown>).sessionId === sessionId,
  );
}

/**
 * The model the session's window uses. After its first turn the `ListSessions` row names it
 * (`requestedModel`, `modelId`). A window with no turn yet names none: then the host's default
 * from `ListModels`, else the first model it lists. Empty when the host names none or cannot be
 * asked.
 */
async function sessionModel(
  socket: string,
  sessionId: string,
  timeoutMs?: number,
): Promise<Record<string, unknown>> {
  try {
    const row = await sessionRow(socket, sessionId, timeoutMs);
    const requested = row?.requestedModel;
    const model = {
      ...(typeof row?.modelId === "string" && row.modelId !== "" ? { modelId: row.modelId } : {}),
      ...(requested !== null && typeof requested === "object" ? { requestedModel: requested } : {}),
    };
    if (Object.keys(model).length > 0) return model;
    const r = await call(socket, "ListModels", {}, timeoutMs);
    const listed = (Array.isArray(r.models) ? r.models : []).map(
      (m) => (m as Record<string, unknown> | null)?.modelId,
    );
    const id = [r.defaultModelId, ...listed].find((v) => typeof v === "string" && v !== "");
    return id === undefined ? {} : { modelId: id };
  } catch {
    return {};
  }
}

/**
 * Start a turn in `sessionId` with `text` as the user's message. The host queues it behind a turn
 * that is running and answers `deliveredAs` QUEUE also when the turn starts at once. Returns the
 * turn's id. The message carries the session's model: without one the host does not take the
 * session's but its own start model, and the turn can fail (seen live on 2.0.15). No caller id is sent: the host would make that id the session's client, and it
 * has no sign-in for it. A turn started this way fires no `UserPromptSubmit` or `Stop` hook
 * (checked live on 2.0.15), so the caller follows it with `sessionStatus`.
 */
export async function sendMessage(
  socket: string,
  sessionId: string,
  text: string,
  timeoutMs?: number,
): Promise<{ turnId?: string; deliveredAs?: string }> {
  const model = await sessionModel(socket, sessionId, timeoutMs);
  const r = await call(socket, "SendMessage", { sessionId, text, ...model }, timeoutMs);
  return {
    ...(typeof r.turnId === "string" ? { turnId: r.turnId } : {}),
    ...(typeof r.deliveredAs === "string" ? { deliveredAs: r.deliveredAs } : {}),
  };
}

/** What a session is doing: `idle`, `busy` (a turn runs or waits for the person) or `missing`. */
export type HostStatus = "idle" | "busy" | "missing";

/** How the host says the session's last turn ended, in Conveno's words (`TurnOutcome`). */
export type HostTurnEnd = "completed" | "interrupted" | "failed" | "max_tokens" | "refused";

/** The host's view of one session: what it is doing and how its last turn ended. */
export interface HostState {
  status: HostStatus;
  /** Unset while the host has not finished a turn in this session, or says nothing about it. */
  lastTurn?: HostTurnEnd;
}

const STATUS_IDLE = "AGENT_HOST_SESSION_STATUS_IDLE";

/** An enum the host sends as its name (`AGENT_HOST_TURN_OUTCOME_FAILED`) or its number. */
function enumIs(v: unknown, name: string, num: number): boolean {
  return (typeof v === "string" && v.endsWith(`_${name}`)) || v === num;
}

/**
 * How the last turn ended, from a `ListSessions` row's `lastTurnOutcome` and `lastTurnStopReason`.
 * A cancel (the person's Ctrl+C, a client quit) is `interrupted`; a failure is `failed`; a turn
 * that stopped for the model's limit or a refusal says so.
 */
export function turnEndOf(row: Record<string, unknown>): HostTurnEnd | undefined {
  const o = row.lastTurnOutcome;
  const r = row.lastTurnStopReason;
  if (enumIs(r, "CLIENT_QUIT", 1000)) return "interrupted";
  if (enumIs(o, "INTERRUPTED", 2)) return "interrupted";
  if (enumIs(r, "REFUSAL", 2)) return "refused";
  if (enumIs(r, "MAX_TOKENS", 3)) return "max_tokens";
  if (enumIs(o, "FAILED", 3)) return "failed";
  if (enumIs(o, "COMPLETED", 1)) return "completed";
  return undefined;
}

/**
 * The state of one session from `ListSessions`. `missing` when the host does not list it. Any
 * status that is not idle (RUNNING, AWAITING_INPUT, ...) counts as busy: a turn that waits for the
 * person has not ended.
 */
export async function sessionState(
  socket: string,
  sessionId: string,
  timeoutMs?: number,
): Promise<HostState> {
  const row = await sessionRow(socket, sessionId, timeoutMs);
  if (!row) return { status: "missing" };
  const lastTurn = turnEndOf(row);
  return {
    status: row.status === STATUS_IDLE ? "idle" : "busy",
    ...(lastTurn !== undefined ? { lastTurn } : {}),
  };
}

/** `sessionState`'s status alone. */
export async function sessionStatus(
  socket: string,
  sessionId: string,
  timeoutMs?: number,
): Promise<HostStatus> {
  return (await sessionState(socket, sessionId, timeoutMs)).status;
}

/**
 * One server-streaming Connect call (enveloped JSON) on the host's socket. Each message goes to
 * `take` until it returns true; then, at the stream's end or after `timeoutMs`, this resolves.
 * Throws `AgentHostError` when the host refuses the call or the socket does not answer.
 */
function stream(
  socket: string,
  method: string,
  body: Record<string, unknown>,
  take: (message: Record<string, unknown>) => boolean,
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const session = http2.connect("http://localhost", {
      createConnection: () => createConnection(socket),
    });
    const finish = (err?: AgentHostError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      session.destroy();
      if (err) reject(err);
      else resolve();
    };
    const timer = setTimeout(() => finish(), timeoutMs);
    session.on("error", (e) => finish(new AgentHostError("unreachable", e.message)));
    session.on("close", () => finish());
    const req = session.request({
      ":method": "POST",
      ":path": `${SERVICE}${method}`,
      "content-type": "application/connect+json",
    });
    let buf = Buffer.alloc(0);
    req.on("response", (h) => {
      if (Number(h[":status"]) !== 200) {
        finish(new AgentHostError("rejected", `${method} was refused (${h[":status"]})`));
      }
    });
    req.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (!settled && buf.length >= 5) {
        const size = buf.readUInt32BE(1);
        if (buf.length < 5 + size) return;
        const end = (buf[0] ?? 0) & 2;
        let message: unknown;
        try {
          message = JSON.parse(buf.subarray(5, 5 + size).toString("utf8"));
        } catch {
          return finish(
            new AgentHostError("rejected", `${method} answered something else than JSON`),
          );
        }
        buf = buf.subarray(5 + size);
        const obj =
          message !== null && typeof message === "object"
            ? (message as Record<string, unknown>)
            : {};
        if (end) {
          return finish(
            obj.error === undefined
              ? undefined
              : new AgentHostError("rejected", `${method} was refused`),
          );
        }
        if (take(obj)) return finish();
      }
    });
    req.on("error", (e) => finish(new AgentHostError("unreachable", e.message)));
    req.on("end", () => finish());
    const json = Buffer.from(JSON.stringify(body));
    const head = Buffer.alloc(5);
    head.writeUInt32BE(json.length, 1);
    req.end(Buffer.concat([head, json]));
  });
}

/** How many of the session's newest events are read to find how a turn ended. */
const EVENTS_LOOKED_AT = 64;
/** How long reading them may take. */
const EVENTS_TIMEOUT_MS = 3_000;

/**
 * Why the turn `turnId` (else the session's last turn) failed, in Grok's own words: the `detail`
 * or the error's `title` of its `turnSettled` event, which `AttachSession` replays from the
 * host's record. Neither the transcript nor `ListSessions` has it (Grok 2.0.15). The attach names
 * no client, so the host routes nothing to this reader. A failure Grok gives no short text for
 * says the endpoint's HTTP status. Undefined when the turn did not fail.
 */
export async function turnError(
  socket: string,
  sessionId: string,
  turnId?: string,
): Promise<string | undefined> {
  if (!SAFE_ID.test(sessionId)) return undefined;
  const last = Number((await sessionRow(socket, sessionId))?.lastEventId);
  if (!Number.isSafeInteger(last) || last <= 0) return undefined;
  let settled: Record<string, unknown> | undefined;
  const from = String(Math.max(0, last - EVENTS_LOOKED_AT));
  await stream(
    socket,
    "AttachSession",
    { sessionId, lastEventId: from },
    (event) => {
      const s = event.turnSettled;
      if (s !== null && typeof s === "object") {
        const row = s as Record<string, unknown>;
        if (turnId === undefined || row.turnId === turnId) settled = row;
      }
      return (turnId !== undefined && settled !== undefined) || Number(event.eventId) >= last;
    },
    EVENTS_TIMEOUT_MS,
  );
  if (!settled || !enumIs(settled.outcome, "FAILED", 3)) return undefined;
  const error = (settled.error ?? {}) as { title?: unknown; httpStatus?: unknown };
  const own = [settled.detail, error.title].find(
    (v): v is string => typeof v === "string" && v.trim() !== "" && v.length <= 200,
  );
  if (own !== undefined) return own.trim();
  return typeof error.httpStatus === "number"
    ? `Grok's model endpoint refused the request (${error.httpStatus})`
    : undefined;
}

/* ---------- the answer, from the host itself ---------- */

/** One field of a protobuf message: its number and a varint, or the bytes of a nested value. */
type Field = { n: number; bytes?: Buffer };

/** The fields of a protobuf message; null when the bytes are not one. Only what the answer needs. */
function fields(buf: Buffer): Field[] | null {
  const out: Field[] = [];
  let i = 0;
  const varint = (): number | null => {
    let r = 0;
    let shift = 0;
    for (;;) {
      const b = buf[i++];
      if (b === undefined || shift > 49) return null;
      r += (b & 127) * 2 ** shift;
      if ((b & 128) === 0) return r;
      shift += 7;
    }
  };
  while (i < buf.length) {
    const tag = varint();
    if (tag === null || tag < 8) return null;
    const n = Math.floor(tag / 8);
    const wire = tag % 8;
    if (wire === 0) {
      if (varint() === null) return null;
      out.push({ n });
    } else if (wire === 1 || wire === 5) {
      i += wire === 1 ? 8 : 4;
      if (i > buf.length) return null;
      out.push({ n });
    } else if (wire === 2) {
      const len = varint();
      if (len === null || i + len > buf.length) return null;
      out.push({ n, bytes: buf.subarray(i, i + len) });
      i += len;
    } else return null;
  }
  return out;
}

/** The text of a field-1 string of a message, when the bytes are a message that starts like one. */
function firstString(buf: Buffer | undefined): string | undefined {
  const f = buf ? fields(buf)?.find((x) => x.n === 1 && x.bytes !== undefined) : undefined;
  if (!f?.bytes) return undefined;
  const text = f.bytes.toString("utf8");
  // A string field, not a nested message or a blob id: valid UTF-8 without control bytes.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
  return text.includes("\ufffd") || /[\u0000-\u0008\u000e-\u001f]/.test(text) ? undefined : text;
}

/** How many of the newest turns are looked at to find the one Conveno's prompt started. */
const TURNS_LOOKED_AT = 4;

/**
 * The answer of a session's turn from the host's own record (`ReadSession`, then the turn's blobs),
 * which holds it also in a window that never showed the turn (the transcript on disk is written by
 * the window, so it stays empty there). A turn is a message of the person's prompt and its steps;
 * a step is the model's text, a tool call or its thinking, told apart by the field the step uses.
 * The answer is the last step of text. With `prompt`, the newest turn whose prompt contains it
 * (the turn Conveno started), else the newest turn. Undefined when the turn has no text (yet), or
 * when any of it does not read the way it was checked (Grok 2.0.15): the caller falls back.
 */
export async function hostAnswer(
  socket: string,
  sessionId: string,
  prompt?: string,
): Promise<string | undefined> {
  if (!SAFE_ID.test(sessionId)) return undefined;
  const read = await call(socket, "ReadSession", { sessionId });
  const state = (read.checkpoint as { conversationState?: { turns?: unknown } } | undefined)
    ?.conversationState;
  const turns = Array.isArray(state?.turns)
    ? state.turns.filter((t): t is string => typeof t === "string")
    : [];
  const blobs = async (ids: string[]): Promise<Map<string, Buffer>> => {
    const got = new Map<string, Buffer>();
    if (ids.length === 0) return got;
    const r = await call(socket, "GetSessionBlobs", { sessionId, blobIds: ids });
    for (const b of Array.isArray(r.blobs) ? r.blobs : []) {
      const row = b as { blobId?: unknown; data?: unknown };
      if (typeof row.blobId === "string" && typeof row.data === "string") {
        got.set(row.blobId, Buffer.from(row.data, "base64"));
      }
    }
    return got;
  };
  const needle = prompt?.trim();
  const newest = turns.slice(-TURNS_LOOKED_AT).reverse();
  const turnBlobs = await blobs(newest);
  for (const id of newest) {
    const turn = turnBlobs.get(id);
    // The turn is a message whose first field holds the prompt's blob id and the step blob ids.
    const body = turn ? fields(turn)?.find((f) => f.n === 1)?.bytes : undefined;
    const parts = body ? fields(body) : null;
    if (!parts) continue;
    const ids = (n: number) =>
      parts
        .filter((f) => f.n === n && f.bytes?.length === 32)
        .map((f) => (f.bytes as Buffer).toString("base64"));
    const [promptId] = ids(1);
    const stepIds = ids(2);
    if (needle !== undefined && needle !== "") {
      const asked = promptId ? firstString((await blobs([promptId])).get(promptId)) : undefined;
      if (asked === undefined || !asked.includes(needle)) continue;
    }
    const steps = await blobs(stepIds);
    for (const sid of [...stepIds].reverse()) {
      // Field 1 of a step is the model's text; 2 is a tool call, 3 its thinking.
      const step = steps.get(sid);
      const message = step ? fields(step)?.find((f) => f.n === 1)?.bytes : undefined;
      const text = firstString(message)?.trim();
      if (text) return text;
    }
    return undefined;
  }
  return undefined;
}

/** How much of a transcript's end is read to find the last answer. */
const ANSWER_TAIL_BYTES = 4 * 1024 * 1024;

/**
 * The text of a transcript line's blocks (`{ role, message: { content: [{ type: "text", text }] } }`),
 * and whether the line is the person's (or Conveno's) prompt rather than a tool result.
 */
function lineText(row: unknown): { role: string; text: string; hasText: boolean } | undefined {
  if (row === null || typeof row !== "object") return undefined;
  const r = row as { role?: unknown; message?: { content?: unknown } };
  const content = r.message?.content;
  if (typeof r.role !== "string") return undefined;
  let text = "";
  let hasText = false;
  if (typeof content === "string") {
    text = content;
    hasText = true;
  } else if (Array.isArray(content)) {
    for (const b of content) {
      if (b !== null && typeof b === "object" && (b as { type?: unknown }).type === "text") {
        const t = (b as { text?: unknown }).text;
        if (typeof t === "string") {
          text += t;
          hasText = true;
        }
      }
    }
  }
  return { role: r.role, text, hasText };
}

/** Where Grok keeps a session's transcript: `agent-host/projects/<folder>/agent-transcripts/<id>/<id>.jsonl`. */
async function transcriptFile(grokHome: string, sessionId: string): Promise<string | undefined> {
  if (!SAFE_ID.test(sessionId)) return undefined;
  const projects = join(grokHome, "agent-host", "projects");
  let folders: string[];
  try {
    folders = await readdir(projects);
  } catch {
    return undefined;
  }
  for (const f of folders) {
    const file = join(projects, f, "agent-transcripts", sessionId, `${sessionId}.jsonl`);
    try {
      await (await open(file, "r")).close();
      return file;
    } catch {
      // Not in this project folder.
    }
  }
  return undefined;
}

/** One prompt of a transcript and the last assistant text after it. */
interface TranscriptTurn {
  asked: boolean;
  answer: string;
}

/**
 * The turn of `prompt` (the text Conveno sent) in a session's transcript on disk, else the last
 * turn. Undefined when there is no transcript, or a prompt not found in the transcript's end.
 */
async function transcriptTurn(
  grokHome: string,
  sessionId: string,
  prompt?: string,
): Promise<TranscriptTurn | undefined> {
  const file = await transcriptFile(grokHome, sessionId);
  if (!file) return undefined;
  try {
    const h = await open(file, "r");
    try {
      const { size } = await h.stat();
      const length = Math.min(size, ANSWER_TAIL_BYTES);
      const buf = Buffer.alloc(length);
      await h.read(buf, 0, length, size - length);
      const lines = buf.toString("utf8").split("\n");
      // A tail cut inside a line: that line is not whole.
      if (size > length) lines.shift();
      const needle = prompt?.trim();
      const turns: TranscriptTurn[] = [];
      for (const line of lines) {
        if (line.trim() === "") continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue;
        }
        const turn = turns.at(-1);
        const row = lineText(parsed);
        if (!row) continue;
        if (row.role === "user" && row.hasText) {
          turns.push({
            asked: needle !== undefined && needle !== "" && row.text.includes(needle),
            answer: "",
          });
        } else if (row.role === "assistant" && row.text.trim() !== "" && turn) {
          turn.answer = row.text;
        }
      }
      return needle !== undefined && needle !== "" ? turns.findLast((t) => t.asked) : turns.at(-1);
    } finally {
      await h.close();
    }
  } catch {
    return undefined;
  }
}

/**
 * The last answer of a session's last turn, read from Grok's transcript on disk: the text of the
 * last assistant message after the last prompt. Undefined when there is no transcript or the turn
 * has no text yet. After a cancel it is whatever was written before it, which is the partial answer.
 * With `prompt` (the text Conveno sent), the answer is the one to that prompt, even when the person
 * typed something after it that the host queued behind. A prompt not found in the transcript's end
 * (a cancelled turn Grok wrote nothing for) has no answer: never an older turn's text.
 */
export async function lastAnswer(
  grokHome: string,
  sessionId: string,
  prompt?: string,
): Promise<string | undefined> {
  const text = (await transcriptTurn(grokHome, sessionId, prompt))?.answer.trim() ?? "";
  return text === "" ? undefined : text;
}
