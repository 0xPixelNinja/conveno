// The recent turns of an ACP worker, built from the `session/update` notifications its agent streams
// (reference/src/acp/docs/protocol/v1/prompt-turn.mdx, "Session updates"). Kept in memory as a ring
// buffer and mirrored to a JSONL file that `conveno attach` tails and peek reads.
//
// Every entry is redacted with @conveno/redact before it is kept or written, so neither the file
// (mode 0600) nor `conveno attach` shows a secret the agent printed. Peek redacts again in the
// daemon, as it does for every transcript. A long agent message is written in parts of at most
// TURN_TEXT_MAX characters, and each part is redacted on its own.
import { chmodSync, renameSync, writeFileSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { redact } from "@conveno/redact";

export interface TurnEntry {
  /** Increases by one per entry over the worker's life, so a reader can tell what it has seen. */
  seq: number;
  role: "user" | "assistant" | "tool" | "system";
  text: string;
  /** ISO-8601. */
  at: string;
}

/** Entries kept in memory and in the file. */
export const TURNS_MAX = 200;
/** Longest text of one entry; a longer agent message is cut. */
export const TURN_TEXT_MAX = 8_000;
/** When the file grows past this it is rewritten with the entries in memory only. */
export const TURNS_FILE_MAX_BYTES = 1_000_000;
/** An agent message being streamed is written out at least this often. */
const FLUSH_MS = 500;

/** The part of an ACP `SessionUpdate` this log reads. Every other variant is ignored. */
export type UpdateLike =
  | { sessionUpdate: "agent_message_chunk"; content: { type: string; text?: string } }
  | {
      sessionUpdate: "tool_call";
      toolCallId: string;
      title?: string | null;
      kind?: string | null;
      status?: string | null;
    }
  | {
      sessionUpdate: "tool_call_update";
      toolCallId: string;
      title?: string | null;
      kind?: string | null;
      status?: string | null;
    }
  | { sessionUpdate: string };

const clip = (s: string): string =>
  s.length <= TURN_TEXT_MAX ? s : `${s.slice(0, TURN_TEXT_MAX - 10)}\n[clipped]`;

export class TurnLog {
  private readonly entries: TurnEntry[] = [];
  private seq = 0;
  private pending = "";
  private timer: NodeJS.Timeout | undefined;
  private size = 0;
  private writes: Promise<void> = Promise.resolve();
  /** Tool calls seen in this session: their latest title and kind, for permission requests. */
  readonly tools = new Map<string, { title?: string; kind?: string }>();

  constructor(
    private readonly path: string | undefined,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (path) {
      writeFileSync(path, "", { mode: 0o600 });
      try {
        chmodSync(path, 0o600);
      } catch {
        // Windows has no POSIX modes.
      }
    }
  }

  /** The entries in memory, oldest first. */
  recent(n = TURNS_MAX): TurnEntry[] {
    return this.entries.slice(-n);
  }

  add(role: TurnEntry["role"], text: string): void {
    if (role !== "assistant") this.flush();
    if (text === "") return;
    const entry: TurnEntry = {
      seq: ++this.seq,
      role,
      // Redacted before it is clipped, so a cut never leaves half a secret behind.
      text: clip(redact(text)),
      at: this.now().toISOString(),
    };
    this.entries.push(entry);
    if (this.entries.length > TURNS_MAX) this.entries.splice(0, this.entries.length - TURNS_MAX);
    this.write(entry);
  }

  /** Feed one `session/update`. Returns a status line when the update says what the agent is doing. */
  update(u: UpdateLike): string | undefined {
    if (u.sessionUpdate === "agent_message_chunk") {
      const c = (u as { content: { type: string; text?: string } }).content;
      if (c.type === "text" && c.text) {
        this.pending += c.text;
        if (this.pending.length >= TURN_TEXT_MAX) this.flush();
        else this.timer ??= setTimeout(() => this.flush(), FLUSH_MS);
      }
      return undefined;
    }
    if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
      const t = u as {
        toolCallId: string;
        title?: string | null;
        kind?: string | null;
        status?: string | null;
      };
      const known = this.tools.get(t.toolCallId) ?? {};
      const next = {
        ...known,
        ...(t.title ? { title: t.title } : {}),
        ...(t.kind ? { kind: t.kind } : {}),
      };
      this.tools.set(t.toolCallId, next);
      if (this.tools.size > 1000) {
        const first = this.tools.keys().next().value;
        if (first !== undefined) this.tools.delete(first);
      }
      const title = next.title ?? next.kind ?? "tool";
      if (u.sessionUpdate === "tool_call") {
        this.add("tool", `${title}${next.kind ? ` (${next.kind})` : ""}`);
        return title;
      }
      if (t.status === "completed" || t.status === "failed")
        this.add("tool", `${title}: ${t.status}`);
      return undefined;
    }
    return undefined;
  }

  /** Write out the agent message streamed so far. */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const text = this.pending;
    this.pending = "";
    if (text.trim() !== "") this.add("assistant", text);
  }

  /** Resolves once every entry so far is on disk. */
  async settle(): Promise<void> {
    this.flush();
    await this.writes;
  }

  private write(entry: TurnEntry): void {
    const path = this.path;
    if (!path) return;
    const line = `${JSON.stringify(entry)}\n`;
    this.writes = this.writes.then(async () => {
      try {
        if (this.size + line.length > TURNS_FILE_MAX_BYTES) {
          // Rewrite with what is in memory. A reader compares `seq`, so it does not print twice.
          const text = this.entries.map((e) => `${JSON.stringify(e)}\n`).join("");
          writeFileSync(`${path}.tmp`, text, { mode: 0o600 });
          renameSync(`${path}.tmp`, path);
          this.size = text.length;
          return;
        }
        await appendFile(path, line, { mode: 0o600 });
        this.size += line.length;
      } catch {
        // A full disk must not stop the worker; the turns stay in memory.
      }
    });
  }
}

/** Parse a turns file. Lines that are not entries are skipped. */
export function parseTurns(text: string): TurnEntry[] {
  const out: TurnEntry[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const v = JSON.parse(line) as Partial<TurnEntry>;
      if (
        typeof v.seq === "number" &&
        typeof v.text === "string" &&
        typeof v.at === "string" &&
        (v.role === "user" || v.role === "assistant" || v.role === "tool" || v.role === "system")
      ) {
        out.push({ seq: v.seq, role: v.role, text: v.text, at: v.at });
      }
    } catch {
      // A line being written.
    }
  }
  return out;
}
