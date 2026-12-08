/**
 * The contract between the app's parts. The shell, the data layer and the screens are built
 * against these types only, so they can change on their own. Change this file first, then the
 * parts.
 */
import type { ModelMenu, ModelMenus, WorkerModelChoice } from "@conveno/core";
import type { CliKind, IpcResult, Session } from "@conveno/protocol";
import type { WorkerAccessChoice } from "../helper-access.js";
import type { LimitsChoice } from "../limits.js";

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
  /** One of the tools the user chose. Absent counts as chosen. Only these can need a fix. */
  chosen?: boolean;
  /** Conveno's setup is in place, even if the program is not on this computer right now. */
  connected?: boolean;
  /** Short, friendly note. No jargon. */
  note?: string;
  /**
   * The installed version is older than this. A warning only, as in `conveno doctor`: the tool
   * still works with what its version supports, so the status is the set-up's, never "blocked".
   */
  olderThan?: string;
  /** Ready, but it cannot run as a helper in the background yet, and why. */
  helperBlock?: HelperBlock;
}

/** Why a ready tool cannot start as a background helper right now. */
export type HelperBlock = "adapter-missing" | "no-npx" | "acp-missing";

/**
 * A helper that would not start. `code` is the stable reason from core (see `SpawnErrorCode`), so
 * the screen can say it in its own words; `message` is the command-style text, the fallback.
 */
export class HelperStartError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "HelperStartError";
  }
}

export interface HealthItem {
  level: "ok" | "warn" | "error" | "info";
  text: string;
  /** Present when the app can fix it (f on home). */
  fixId?: string;
}

/** One line of the setup check. */
export interface CheckupLine {
  level: "ok" | "warn" | "error" | "info";
  text: string;
  /** Present when the app can fix it. */
  fixId?: string;
}

/** The setup check: Conveno itself, then each tool, then the helpers, as plain lines. */
export interface Checkup {
  groups: { title: string; note?: string; lines: CheckupLine[] }[];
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
  /** Helpers may fetch the Claude and Codex helpers when needed. */
  helpers: boolean;
}

/** Where a pairing stands, as far as the screen needs to know. */
interface PairProgress {
  state: string;
  error?: string;
  /** With `failed`: the plan links no more computers, so the screen offers the upgrade. */
  reason?: "device_limit";
  /** While nobody has answered: a plain hint, such as both computers choosing Add. */
  notice?: string;
}

/** One line of the activity list under the board. */
export interface ActivityEntry {
  id: number;
  /** When it happened, in epoch milliseconds. */
  at: number;
  /** Plain words: `Claude Code → Codex "run the tests"`, `Codex woke up`, `Grok Build joined`. */
  text: string;
}

/** The latest message between two sessions, so the board can run a dot from sender to recipient. */
export interface MessageEvent {
  /** The message id. A new one starts a new dot. */
  id: string;
  /** Session id of the sender, or `you` for the owner. */
  from: string;
  /** Session id of the recipient when it is a session on the board. */
  to?: string;
  at: number;
}

/** Everything the screens read. Kept up to date by the store from `events.subscribe`. */
export interface AppState {
  /** `stopped`: `conveno uninstall` stopped the background service; the app does not start it again. */
  connection: "connecting" | "ready" | "daemon-down" | "stopped" | "error";
  connectionDetail?: string;
  /** Every session that is open or away, and the lead even when its window is closed; on this computer and others (remote). */
  sessions: Session[];
  relay?: RelayStatus;
  devices?: DeviceList;
  /** `status` is the subscription's (Stripe) status; `canceled` once a subscription has ended. */
  account?: { signedIn: boolean; plan?: string; status?: string; trialDaysLeft?: number };
  setup?: { clis: CliCheck[]; health: HealthItem[] };
  /** The last 50 things that happened, oldest first. */
  activity: ActivityEntry[];
  /** The latest message between two sessions. */
  lastMessage?: MessageEvent;
  /** The latest change of lead that moved things from one lead to another. `n` counts them. */
  swap?: {
    n: number;
    name: string;
    helpers: number;
    messages: number;
    tasks: number;
    needs: number;
  };
  /** A newer Conveno on npm. `installed` once the update ran: the new one starts on the next open. */
  update?: { current: string; latest: string; installed?: boolean };
}

/** What `installUpdate` came to. */
export type UpdateOutcome =
  | { kind: "done" }
  | { kind: "failed"; reason: string; command: string }
  /** Conveno cannot tell how it was installed: the person runs `command`. */
  | { kind: "manual"; command: string };

export interface WorkerModelsData {
  /** The chosen CLIs that can run in the background, with the name to show. */
  clis: { cli: CliKind; name: string }[];
  choices: Partial<Record<CliKind, WorkerModelChoice>>;
  menus: ModelMenus;
}

export type ModelMenuProbe = { ok: true; menu: ModelMenu } | { ok: false; message: string };

/** Everything the screens can do. Each returns when the daemon has answered. */
export interface AppActions {
  send(to: string, text: string): Promise<void>;
  /** Make a session the lead. */
  setLead(sessionId: string): Promise<void>;
  /** Leave no lead. */
  clearLead(): Promise<void>;
  rename(sessionId: string, name: string): Promise<void>;
  /** Take a session out of the list, with its unread messages. A window still open comes back. */
  remove(sessionId: string): Promise<void>;
  spawn(p: {
    cli: string;
    cwd: string;
    /** Open a terminal window instead of running in the background. */
    window: boolean;
    name?: string;
    prompt: string;
    /** Background only. Default: what Helper access says. */
    access?: "research" | "read" | "edit" | "full";
    /** The tool's own model name. Default: what Helper models says, else the tool's own. */
    model?: string;
  }): Promise<{ sessionId?: string; name?: string }>;
  /** Can a helper open in a terminal window on this computer (a terminal program is there). */
  canOpenWindow(): boolean;
  /** The folder a new helper works in, as shown (`~` for the home folder). */
  workFolder(): string;
  /**
   * Stop a helper Conveno started in the background, and wait until it has ended. Throws with a
   * plain reason for anything else (a window, another computer, a session Conveno did not start).
   */
  stop(sessionId: string): Promise<void>;
  /** Read the whole setup check again. */
  getCheckup(): Promise<Checkup>;
  refreshSetup(): Promise<void>;
  /** What `applyFix` would change, without changing anything. */
  planFix(fixId: string): Promise<FixPlan>;
  applyFix(fixId: string): Promise<void>;
  getExtras(): Promise<Extras>;
  setHelpers(on: boolean): Promise<void>;
  /**
   * Start pairing: `invite` (the default) on the computer that adds, `join` on the computer that
   * joins. Returns when the other machine has answered, with this machine's code.
   */
  pair(
    role?: "invite" | "join",
    onNotice?: (notice: string | undefined) => void,
  ): Promise<{ words: string[]; expiresAt: string }>;
  pairStatus(): Promise<PairProgress | undefined>;
  /** `code` is what the other computer shows, as typed. Throws with a plain reason when wrong. */
  confirmPair(code: string): Promise<void>;
  /**
   * Stop pairing, at any step. `linked` when it had already finished; else nothing got linked.
   * Throws with a plain reason when it cannot stop now.
   */
  cancelPair(): Promise<"stopped" | "linked">;
  revokeDevice(deviceId: string): Promise<void>;
  /** Rename this computer. Returns the name the daemon saved. Throws with a plain reason. */
  renameDevice(name: string): Promise<string>;
  /** Take the relay's list after a conflict, by its full head. `member` is false when this computer is not in it. */
  acceptDeviceList(head: string): Promise<{ member: boolean }>;
  /**
   * Forget this computer's copy of the list, so it can be linked again. `newIdentity` when it
   * started over as a new computer, which needs a new sign-in.
   */
  resetDeviceList(): Promise<{ newIdentity: boolean }>;
  openAccountPage(): Promise<void>;
  /** Open the page where the 14-day trial starts, in the browser. */
  startTrial(): Promise<void>;
  /** What background helpers may do, as saved (the defaults when never chosen). */
  getWorkerAccess(): Promise<WorkerAccessChoice>;
  setWorkerAccess(choice: WorkerAccessChoice): Promise<void>;
  /** How much the sessions may do by themselves, as saved (the defaults when never chosen). */
  getLimits(): Promise<LimitsChoice>;
  setLimits(choice: LimitsChoice): Promise<void>;
  /** May the lead answer a helper's requests? Off means only the person does. */
  getLeadAnswers(): Promise<boolean>;
  setLeadAnswers(on: boolean): Promise<void>;
  /**
   * Answer something a session waits on you for, from this screen. Throws with a plain reason
   * (already answered or timed out, answer in the window, answer not accepted).
   */
  answerNeed(
    sessionId: string,
    needId: string,
    answer: { optionId?: string; text?: string },
  ): Promise<void>;
  /** The CLIs helpers can run, the user's default model for each, and the menus remembered so far. */
  getWorkerModels(): Promise<WorkerModelsData>;
  /** Save the defaults for every CLI. An empty map removes the setting. */
  setWorkerModels(choices: Partial<Record<CliKind, WorkerModelChoice>>): Promise<void>;
  /**
   * Start the CLI's ACP server and ask which models and efforts it offers. No prompt is sent.
   * Aborting `signal` stops the CLI.
   */
  probeModelMenu(cli: CliKind, signal?: AbortSignal): Promise<ModelMenuProbe>;
  /** Remember a menu the CLI offered, so the next visit does not ask again. */
  rememberModelMenu(cli: CliKind, menu: ModelMenu): Promise<void>;
  /** Ask npm now (even when the daily check is off) for the newest Conveno. Never throws. */
  checkUpdate(): Promise<{ current: string; latest?: string }>;
  /** Install the newest Conveno the way this one was installed. `onLine` gets progress lines. */
  installUpdate(onLine?: (line: string) => void): Promise<UpdateOutcome>;
  /** Read the account and the other computers again, such as after signing in or out. */
  refreshAccount(): Promise<void>;
}

export interface Store {
  getState(): AppState;
  subscribe(listener: () => void): () => void;
  actions: AppActions;
  /** The clock the screens read, in epoch milliseconds. Default: the system's. */
  now?(): number;
  close(): Promise<void>;
}
