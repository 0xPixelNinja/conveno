/**
 * The contract between the app's parts. The shell, the data layer and the screens are built
 * against these types only, so they can change on their own. Change this file first, then the
 * parts.
 */
import type { IpcResult, Message, Session, Ticket } from "@conveno/protocol";

/* ---------- data ---------- */

export type RelayStatus = IpcResult<"relay.status">;
export type DeviceList = IpcResult<"devices.list">;
export type PeekResult = IpcResult<"peek.request">;

/** One row of the Setup checklist, from the same checks as `conveno doctor`. */
export interface CliCheck {
  cli: string;
  /** Display name, such as "Claude Code". */
  label: string;
  version?: string;
  status: "ready" | "needs-update" | "not-set-up" | "blocked" | "not-installed";
  /** Short, friendly note. No jargon. */
  note?: string;
}

export interface HealthItem {
  level: "ok" | "warn" | "error" | "info";
  text: string;
  /** Present when ⏎ can fix it from the app. */
  fixId?: string;
}

/** One file a fix would change, as the Setup screen shows it. */
export interface FixFile {
  /** With `~` for the home folder. */
  path: string;
  isNew: boolean;
  deleted: boolean;
  /** What changes, in the adapter's words. */
  summary: string;
  /** Unified diff lines: `+` added, `-` removed, `@@` headers. */
  lines: string[];
}

export interface FixPlan {
  files: FixFile[];
  /** Set when the plan could not be made. The screen shows it instead of asking. */
  error?: string;
}

/** The two switches under Extras on the Setup screen. */
export interface Extras {
  /** Workers may fetch the Claude and Codex helpers when needed. */
  helpers: boolean;
  /** The "ask me before risky commands" hook is installed. */
  askBeforeRisky: boolean;
  /** Desktop notifications are wanted (saved setting; default on). */
  notifyDesktop?: boolean;
  /** `CONVENO_NOTIFY=0` is set, so the saved setting has no effect. */
  notifyForcedOff?: boolean;
}

/** Where a pairing stands, as far as the screen needs to know. */
export interface PairProgress {
  state: string;
  error?: string;
}

/** Everything the screens read. Kept up to date by the store from `events.subscribe`. */
export interface AppState {
  connection: "connecting" | "ready" | "daemon-down" | "error";
  connectionDetail?: string;
  /** Every session, this machine's and other machines' (remote), owner excluded. */
  sessions: Session[];
  /** Messages for the owner ("you"), newest last. */
  inbox: Message[];
  /** Messages to the owner that nobody has marked read yet, as the daemon counts them. */
  unread: number;
  /** Tickets addressed to the owner, plus permission tickets the owner may answer. */
  tickets: Ticket[];
  relay?: RelayStatus;
  devices?: DeviceList;
  account?: { signedIn: boolean; plan?: string; trialDaysLeft?: number };
  setup?: { clis: CliCheck[]; health: HealthItem[] };
  /** Recent messages per session id, for the side panel and the chat view. */
  history: Record<string, Message[]>;
  /** Per session id: older messages exist on the daemon than the ones in `history`. */
  historyMore: Record<string, boolean>;
}

/** Everything the screens can do. Each returns when the daemon has answered. */
export interface AppActions {
  send(to: string, text: string): Promise<void>;
  answerTicket(ticketId: string, response: string): Promise<void>;
  /** Permission tickets: allow once or deny. */
  decide(ticketId: string, allow: boolean): Promise<void>;
  setAuto(sessionId: string, on: boolean): Promise<void>;
  stop(sessionId: string): Promise<void>;
  rename(sessionId: string, name: string): Promise<void>;
  forget(sessionId: string): Promise<void>;
  peek(sessionId: string): Promise<PeekResult>;
  spawn(p: {
    cli: string;
    cwd: string;
    mode: "acp" | "visible" | "headless";
    name?: string;
    prompt: string;
    auto: boolean;
  }): Promise<{ sessionId?: string }>;
  /** Load the newest page of a session's messages into `history` (and set `historyMore`). */
  loadHistory(sessionId: string): Promise<void>;
  /** Load the page before the oldest message held. Resolves false when there is nothing older. */
  loadOlder(sessionId: string): Promise<boolean>;
  refreshSetup(): Promise<void>;
  /** What `applyFix` would change, without changing anything. */
  planFix(fixId: string): Promise<FixPlan>;
  applyFix(fixId: string): Promise<void>;
  getExtras(): Promise<Extras>;
  setHelpers(on: boolean): Promise<void>;
  /** Save whether to tell the owner on the desktop when something needs them. */
  setNotify(on: boolean): Promise<void>;
  /** Start pairing. Returns when the other machine has joined, with this machine's code. */
  pair(): Promise<{ words: string[]; expiresAt: string }>;
  pairStatus(): Promise<PairProgress | undefined>;
  /** `code` is what the other machine shows, as typed. Throws with a plain reason when wrong. */
  confirmPair(code: string): Promise<void>;
  /** Stop pairing. Nothing gets linked. */
  cancelPair(): Promise<void>;
  /** Mark messages to the owner as read, so the unread count goes down. */
  markRead(ids: string[]): Promise<void>;
  revokeDevice(deviceId: string): Promise<void>;
  openAccountPage(): Promise<void>;
}

export interface Store {
  getState(): AppState;
  subscribe(listener: () => void): () => void;
  actions: AppActions;
  close(): Promise<void>;
}

/* ---------- layout ---------- */

/** wide ≥ 120 columns: list plus side panel. normal 80–119: list only. tiny < 60: asks to widen. */
export type Layout = "wide" | "normal" | "narrow" | "tiny";

export function layoutFor(columns: number): Layout {
  if (columns >= 120) return "wide";
  if (columns >= 80) return "normal";
  if (columns >= 60) return "narrow";
  return "tiny";
}

/* ---------- screens ---------- */

export type ScreenId = "sessions" | "you" | "new" | "devices" | "setup";

export const SCREENS: { id: ScreenId; key: string; title: string }[] = [
  { id: "sessions", key: "1", title: "Sessions" },
  { id: "you", key: "2", title: "You" },
  { id: "new", key: "3", title: "New" },
  { id: "devices", key: "4", title: "Devices" },
  { id: "setup", key: "5", title: "Setup" },
];

/** One key the key bar shows and `?` lists. */
export interface KeyHint {
  key: string;
  label: string;
}

/** A row in the command palette. */
export interface Command {
  id: string;
  label: string;
  key?: string;
  /** Lower ranks show first. */
  rank?: number;
  run(): void | Promise<void>;
}

export interface ScreenProps {
  state: AppState;
  actions: AppActions;
  layout: Layout;
  /** Rows available for the screen body (terminal rows minus top bar, tabs and key bar). */
  rows: number;
  columns: number;
  /** False while the palette or help owns the keyboard. A screen's own text box is its business: it calls `setTyping`. */
  active: boolean;
  /** The item `go(screen, focus)` asked to focus (a session id, a ticket id), if any. */
  focus?: string | undefined;
  /** Tell the shell which keys to show in the key bar (5–7 main ones). */
  setKeys(keys: KeyHint[]): void;
  /** Add commands to the palette while this screen is shown. */
  setCommands(cmds: Command[]): void;
  /** Switch screen, optionally focusing an item (a session id, a ticket id). */
  go(screen: ScreenId, focus?: string): void;
  /** Short message in the key bar, such as "Sent to codex-fix". Clears itself. */
  toast(text: string, level?: "ok" | "warn" | "error"): void;
  /** Screens with a text box call this so every global key (1–5, q, /) stops while typing. */
  setTyping(typing: boolean): void;
  /**
   * Keys this screen uses itself right now, such as `1`–`3` for answer options or `y`/`n` for a
   * confirmation. The shell skips only these. Call with `[]` to release them.
   */
  claimKeys(keys: string[]): void;
}
