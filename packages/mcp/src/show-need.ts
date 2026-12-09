/**
 * `show_need`: a helper's question or permission request, shown to the person as a question box
 * (an MCP form elicitation) in this session's own window. The AI only calls the tool; it never
 * sees or picks the answer. The tool result names the helper and the kind of outcome only.
 */
import type { ConvenoClient } from "@conveno/core";
import { cliDescriptor } from "@conveno/core";
import {
  type IpcResult,
  NEED_ANSWER_MAX,
  NEED_WAIT_MAX_MS,
  type NeedAnswer,
  type NeedsYou,
  RpcErrorCode,
  type SessionId,
} from "@conveno/protocol";
import type { ElicitRequestFormParams, ElicitResult } from "@modelcontextprotocol/sdk/types.js";

/** Most needs one `show_need` call shows, one after another. */
export const SHOW_NEED_MAX = 5;
/** Longest one `show_need` call stays open. */
export const SHOW_NEED_MAX_MS = 10 * 60_000;
/** A box the host closes faster than this was refused by the host, not by the person. */
export const FORM_REFUSED_FAST_MS = 1_000;
/** Host refusals in a row after which this window stops taking question boxes. */
export const FORM_REFUSALS_OFF = 2;
/** How long each wait on the daemon lasts before it asks again. */
const WAIT_STEP_MS = 60_000;

export const SHOW_NEED_DESCRIPTION =
  "Show the user a question or permission request from a helper you started, as a question box in this window. Call it when a Conveno note says your helper is waiting for the user. You can't answer it: only the user does, in the box. You only learn whether it was answered, allowed or denied.";

type Presentation = NonNullable<IpcResult<"needs.present">["presentation"]>;
type Asker = Presentation["from"];

/** How one box ended, as the AI may know it. Never the person's words. */
export type BoxOutcome =
  | { kind: "answered"; effect: "allow_once" | "allow_always" | "deny" | "other" }
  | { kind: "elsewhere" }
  | { kind: "lost" }
  | { kind: "gone" }
  | { kind: "window" }
  | { kind: "timeout" }
  | { kind: "not_here" };

export interface ShowNeedDeps {
  client: ConvenoClient;
  /** Open a form in the host's window. Rejects on a timeout or an abort. */
  elicit: (
    form: ElicitRequestFormParams,
    opts: { timeout: number; signal: AbortSignal },
  ) => Promise<ElicitResult>;
  now?: () => number;
}

const who = (a: Asker): string => `${a.name} (${cliDescriptor(a.cli)?.name ?? a.cli})`;

/** The form for one need: a required choice, and a reply line when the need takes typed text. */
export function needForm(from: Asker, need: NeedsYou): ElicitRequestFormParams {
  const tool = need.tool && !need.text.toLowerCase().startsWith(need.tool.toLowerCase());
  const what = `${tool ? `${need.tool}: ` : ""}${need.text}`;
  const head =
    need.kind === "permission" ? `${who(from)} asks permission` : `${who(from)} asks you`;
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  const options = need.options ?? [];
  if (options.length > 0) {
    properties.choice = {
      type: "string",
      title: "Answer",
      oneOf: options.map((o) => ({ const: o.id, title: o.label })),
    };
    // With a reply line the choice is optional: a typed reply alone is an answer.
    if (!need.allowText) required.push("choice");
  }
  if (need.allowText) {
    properties.reply = {
      type: "string",
      title: options.length > 0 ? "Or type a reply" : "Reply",
      minLength: 1,
      maxLength: NEED_ANSWER_MAX,
    };
    if (options.length === 0) required.push("reply");
  }
  return {
    mode: "form",
    message: `${head}: ${what}`,
    requestedSchema: {
      type: "object",
      properties,
      required,
    } as ElicitRequestFormParams["requestedSchema"],
  };
}

/** The person's answer from an accepted form, or undefined when it holds none. */
export function answerOf(need: NeedsYou, content: ElicitResult["content"]): NeedAnswer | undefined {
  const choice = content?.choice;
  const reply = typeof content?.reply === "string" ? content.reply.trim() : "";
  const optionId =
    typeof choice === "string" && need.options?.some((o) => o.id === choice) ? choice : undefined;
  const text = need.allowText && reply !== "" ? reply.slice(0, NEED_ANSWER_MAX) : undefined;
  if (optionId === undefined && text === undefined) return undefined;
  return {
    ...(optionId !== undefined ? { optionId } : {}),
    ...(text !== undefined ? { text } : {}),
  };
}

const EFFECT_WORDS = {
  allow_once: "allowed it once",
  allow_always: "always allowed it",
  deny: "denied it",
  other: "answered",
} as const;

/** One line for the AI about one box. */
export function outcomeLine(from: Asker, o: BoxOutcome): string {
  const name = who(from);
  switch (o.kind) {
    case "answered":
      return `The user ${EFFECT_WORDS[o.effect]} here for ${name}.`;
    case "elsewhere":
      return `${name} was answered in Conveno or in its own window. ${STALE_BOX_HINT}`;
    case "window":
      return `${name} was answered in its own window. ${STALE_BOX_HINT}`;
    case "lost":
      return `Conveno restarted while the box for ${name} was open, so that answer was not used. The question is still open: call show_need again to ask the user.`;
    case "gone":
      return `${name} stopped waiting.`;
    case "timeout":
      return `${name} got no answer here in time.`;
    case "not_here":
      return `The user closed the box for ${name}. It is still open in Conveno and in its own window.`;
  }
}

/**
 * Some hosts keep the box open after the server cancels it (Claude Code 2.1.339 ignores the
 * `notifications/cancelled` the SDK sends when the request is aborted). Said right away, so the AI
 * can tell the person that nothing they pick there changes anything.
 */
const STALE_BOX_HINT =
  "The box may stay open in this window. If the user answers it, nothing changes: the first answer stands.";

/** What the AI is told when the user answered a box that was already answered elsewhere. */
export const lateAnswerNote = (names: readonly string[]): string =>
  `The user answered a question box for ${names.join(" and ")} after it was already answered elsewhere. That answer was not used: the first answer stands. Tell the user so.`;

/**
 * Boxes closed because their need was answered elsewhere, kept for a while so a late answer to one
 * of them (the host still showed it) is noticed and reported once, never silently ignored. The
 * host's late reply reaches the SDK as a response to a request it no longer knows; the server's
 * `onerror` hands those here.
 */
export function staleBoxes(now: () => number = Date.now, ttlMs = SHOW_NEED_MAX_MS) {
  let open: { name: string; at: number }[] = [];
  const notes: string[] = [];
  return {
    /** Boxes just closed because the need was answered elsewhere. */
    add(askers: readonly Asker[]): void {
      const t = now();
      open = [
        ...open.filter((b) => t - b.at < ttlMs),
        ...askers.map((a) => ({ name: who(a), at: t })),
      ];
    },
    /**
     * An error the SDK reported. True when it was a form reply to a box closed earlier: the user
     * answered it. Declined and closed boxes say nothing.
     */
    late(message: string): boolean {
      if (!message.includes("unknown message ID")) return false;
      const t = now();
      open = open.filter((b) => t - b.at < ttlMs);
      const json = message.slice(message.indexOf("{"));
      let action: unknown;
      try {
        action = (JSON.parse(json) as { result?: { action?: unknown } }).result?.action;
      } catch {
        return false;
      }
      if (
        open.length === 0 ||
        (action !== "accept" && action !== "decline" && action !== "cancel")
      ) {
        return false;
      }
      const box = open.shift();
      if (action === "accept" && box) notes.push(lateAnswerNote([box.name]));
      return true;
    },
    /** The notes waiting for the AI, once each. */
    take(): string[] {
      return notes.splice(0);
    },
  };
}

const isNotFound = (e: unknown): boolean =>
  (e as { code?: unknown } | null)?.code === RpcErrorCode.NotFound;

/** Wait for the need to be answered or cleared, until `signal` aborts. */
async function waitNeed(
  client: ConvenoClient,
  sessionId: SessionId,
  id: string,
  signal: AbortSignal,
): Promise<"answered" | "window" | "cleared" | "aborted"> {
  while (!signal.aborted) {
    try {
      const r = await client["needs.wait"]({
        sessionId,
        id,
        timeoutMs: Math.min(WAIT_STEP_MS, NEED_WAIT_MAX_MS),
        peek: true,
      });
      if (signal.aborted) break;
      if (r.outcome === "cleared" && r.reason === "answered_elsewhere") return "window";
      if (r.outcome !== "timeout") return r.outcome;
    } catch {
      if (signal.aborted) break;
      // The daemon may be restarting; the form stays open, so ask again shortly.
      await new Promise((res) => setTimeout(res, 1_000).unref());
    }
  }
  return "aborted";
}

/**
 * Show one need as a box, while waiting on it in the daemon. The first to finish wins: an answer
 * elsewhere closes the box, and an answer in the box goes to the daemon as `box`.
 */
async function showOne(
  deps: ShowNeedDeps,
  asker: SessionId,
  pres: Presentation,
  timeoutMs: number,
  outer: AbortSignal | undefined,
): Promise<{ outcome: BoxOutcome; fast: boolean; cancelled?: true }> {
  const { client } = deps;
  const now = deps.now ?? Date.now;
  const box = new AbortController();
  const stop = (): void => box.abort();
  outer?.addEventListener("abort", stop, { once: true });
  const started = now();
  const formP = deps
    .elicit(needForm(pres.from, pres.need), { timeout: timeoutMs, signal: box.signal })
    .then(
      (r) => ({ type: "form" as const, r }),
      (e: unknown) => ({ type: "error" as const, e }),
    );
  const waitP = waitNeed(client, pres.from.sessionId, pres.need.id, box.signal).then((w) => ({
    type: "wait" as const,
    w,
  }));
  const release = (): Promise<unknown> =>
    client["needs.release"]({ sessionId: asker, presentationId: pres.id }).catch(() => undefined);
  try {
    const first = await Promise.race([formP, waitP]);
    if (first.type === "wait") {
      // Answered on Conveno's screen or in the helper's window, or it ended: close the box.
      box.abort();
      await formP;
      const kind = first.w === "answered" ? "elsewhere" : first.w === "window" ? "window" : "gone";
      // The abort sent the host `notifications/cancelled`; the box may still stay up there.
      return { outcome: { kind }, fast: false, cancelled: true };
    }
    box.abort();
    const fast = now() - started < FORM_REFUSED_FAST_MS;
    if (first.type === "error") {
      await release();
      if (outer?.aborted) return { outcome: { kind: "not_here" }, fast: false };
      const timedOut = (first.e as { code?: unknown } | null)?.code === -32001;
      return { outcome: { kind: timedOut ? "timeout" : "not_here" }, fast: !timedOut && fast };
    }
    const r = first.r;
    const answer = r.action === "accept" ? answerOf(pres.need, r.content) : undefined;
    if (!answer) {
      // Esc or decline: "not here", never a deny. The need stays open elsewhere.
      await release();
      return { outcome: { kind: "not_here" }, fast: r.action !== "accept" && fast };
    }
    try {
      await client["needs.answer"]({
        sessionId: pres.from.sessionId,
        id: pres.need.id,
        answer,
        via: "box",
        presentationId: pres.id,
      });
    } catch (e) {
      // Answered elsewhere a moment before, or the helper stopped waiting. Or Conveno restarted and
      // no longer knows the box: the question is still open.
      if ((e as { reason?: unknown } | null)?.reason === "box_lost")
        return { outcome: { kind: "lost" }, fast: false };
      return { outcome: { kind: isNotFound(e) ? "elsewhere" : "not_here" }, fast: false };
    }
    const effect =
      pres.need.options?.find((o) => o.id === answer.optionId)?.effect ?? ("other" as const);
    return { outcome: { kind: "answered", effect }, fast: false };
  } finally {
    outer?.removeEventListener("abort", stop);
  }
}

export interface ShowNeedRun {
  text: string;
  /** Boxes the host closed at once, without the person. */
  refusedFast: number;
  /** Boxes the person saw (anything that was not refused at once). */
  shown: number;
  /** Askers whose box was closed because the need was answered elsewhere. */
  stale: Asker[];
}

/**
 * Show the open needs routed to `asker`, oldest first, one box at a time: at most `SHOW_NEED_MAX`
 * of them and `SHOW_NEED_MAX_MS` in all. Stops at the first box the person closes.
 */
export async function showNeeds(
  deps: ShowNeedDeps,
  asker: SessionId,
  outer?: AbortSignal,
): Promise<ShowNeedRun> {
  const now = deps.now ?? Date.now;
  const deadline = now() + SHOW_NEED_MAX_MS;
  const lines: string[] = [];
  let inWindow: Asker[] = [];
  let refusedFast = 0;
  let shown = 0;
  let closed = false;
  const stale: Asker[] = [];
  for (let n = 0; n < SHOW_NEED_MAX && !outer?.aborted; n++) {
    const left = deadline - now();
    if (left <= 0) break;
    const res = await deps.client["needs.present"]({ sessionId: asker });
    if (n === 0) inWindow = res.inWindow;
    const pres = res.presentation;
    if (!pres) break;
    const expires = pres.need.expiresAt ? Date.parse(pres.need.expiresAt) - now() : left;
    const timeout = Math.max(1_000, Math.min(left, Number.isNaN(expires) ? left : expires));
    const { outcome, fast, cancelled } = await showOne(deps, asker, pres, timeout, outer);
    if (fast) refusedFast++;
    else shown++;
    lines.push(outcomeLine(pres.from, outcome));
    if (cancelled && (outcome.kind === "elsewhere" || outcome.kind === "window")) {
      stale.push(pres.from);
    }
    if (outcome.kind === "not_here") {
      closed = true;
      break;
    }
    // The AI asks again with a new call: its line says so.
    if (outcome.kind === "lost") break;
  }
  for (const a of inWindow) {
    lines.push(`${who(a)} is asking in its own window. The user answers there.`);
  }
  if (lines.length === 0)
    return { text: "Nothing is waiting for the user here.", refusedFast, shown, stale };
  if (closed) lines.push("Don't call show_need again until a new note arrives.");
  lines.push("Don't answer for these sessions yourself.");
  return { text: lines.join("\n"), refusedFast, shown, stale };
}
