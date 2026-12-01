/**
 * The contract between the app's parts. The shell, the data layer and the screens are built
 * against these types only, so they can change on their own. Change this file first, then the
 * parts.
 */
import type { IpcResult, Session } from "@conveno/protocol";

/* ---------- data ---------- */

export type RelayStatus = IpcResult<"relay.status">;
export type DeviceList = IpcResult<"devices.list">;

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

/** An optional yes/no setup init would ask about; off unless the user ticks it. */
export interface FixOption {
  /** The CLI it belongs to, as in `init:<cli>`. */
  cli: string;
  id: string;
  /** The same one-line question `conveno init` asks. */
  question: string;
}

export interface FixPlan {
  files: FixFile[];
  /** Optional setups not turned on yet. Tick one by adding its id to the fix id: `init:<cli>:<id>`. */
  options?: FixOption[];
  /** Set when the plan could not be made. The screen shows it instead of asking. */
  error?: string;
}

/** The switches under Extras on the Setup screen. */
export interface Extras {
  /** Workers may fetch the Claude and Codex helpers when needed. */
  helpers: boolean;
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
  /** Every session that is online, this machine's and other machines' (remote). */
  sessions: Session[];
  relay?: RelayStatus;
  devices?: DeviceList;
  account?: { signedIn: boolean; plan?: string; trialDaysLeft?: number };
  setup?: { clis: CliCheck[]; health: HealthItem[] };
}

/** Everything the screens can do. Each returns when the daemon has answered. */
export interface AppActions {
  send(to: string, text: string): Promise<void>;
  /** Make a session the lead. */
  setLead(sessionId: string): Promise<void>;
  /** Leave no lead. */
  clearLead(): Promise<void>;
  stop(sessionId: string): Promise<void>;
  rename(sessionId: string, name: string): Promise<void>;
  spawn(p: {
    cli: string;
    cwd: string;
    /** Open a terminal window instead of running in the background. */
    window: boolean;
    name?: string;
    prompt: string;
  }): Promise<{ sessionId?: string }>;
  refreshSetup(): Promise<void>;
  /** What `applyFix` would change, without changing anything. */
  planFix(fixId: string): Promise<FixPlan>;
  applyFix(fixId: string): Promise<void>;
  getExtras(): Promise<Extras>;
  setHelpers(on: boolean): Promise<void>;
  /** Start pairing. Returns when the other machine has joined, with this machine's code. */
  pair(): Promise<{ words: string[]; expiresAt: string }>;
  pairStatus(): Promise<PairProgress | undefined>;
  /** `code` is what the other machine shows, as typed. Throws with a plain reason when wrong. */
  confirmPair(code: string): Promise<void>;
  /** Stop pairing. Nothing gets linked. */
  cancelPair(): Promise<void>;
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

export type ScreenId = "sessions" | "new" | "devices" | "setup";

export const SCREENS: { id: ScreenId; key: string; title: string }[] = [
  { id: "sessions", key: "1", title: "Sessions" },
  { id: "new", key: "2", title: "New" },
  { id: "devices", key: "3", title: "Devices" },
  { id: "setup", key: "4", title: "Setup" },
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
  /** The item `go(screen, focus)` asked to focus (a session id), if any. */
  focus?: string | undefined;
  /** Tell the shell which keys to show in the key bar (5–7 main ones). */
  setKeys(keys: KeyHint[]): void;
  /** Add commands to the palette while this screen is shown. */
  setCommands(cmds: Command[]): void;
  /** Switch screen, optionally focusing an item (a session id). */
  go(screen: ScreenId, focus?: string): void;
  /** Short message in the key bar, such as "Sent to codex-fix". Clears itself. */
  toast(text: string, level?: "ok" | "warn" | "error"): void;
  /** Screens with a text box call this so every global key (1–4, q, /) stops while typing. */
  setTyping(typing: boolean): void;
  /**
   * Keys this screen uses itself right now, such as `y`/`n` for a confirmation. The shell skips only these. Call with `[]` to release them.
   */
  claimKeys(keys: string[]): void;
}
