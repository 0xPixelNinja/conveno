/**
 * The contract between the app's parts. The shell, the data layer and the screens are built
 * against these types only, so they can change on their own. Change this file first, then the
 * parts.
 */
import type { ModelMenu, ModelMenus, WorkerModelChoice } from "@conveno/core";
import type { CliKind, IpcResult, LinkRequest, Session, TurnOutcome } from "@conveno/protocol";
import type { WorkerAccessChoice } from "../helper-access.js";
import type { LimitsChoice } from "../limits.js";
import type { LinkView } from "./pair.js";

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

/** Where web approval stands, as the screen needs it. */
export interface WebApprovalNow {
  state: IpcResult<"devices.webApproval">["state"];
  /** The setup page, for a person whose browser did not open. */
  url?: string;
  /** The running setup, while one runs. */
  ticket?: string;
  approvers: IpcResult<"devices.webApproval">["approvers"];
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
  /** Every session that is open or away; on this computer and others (remote). */
  sessions: Session[];
  relay?: RelayStatus;
  devices?: DeviceList;
  /** New computers asking this one to link them, as the daemon has them. */
  requests: LinkRequest[];
  /** `status` is the subscription's (Stripe) status; `canceled` once a subscription has ended. */
  account?: {
    signedIn: boolean;
    /** The server answered, so `plan` and `status` are its. Without it, the plan is unknown. */
    checked: boolean;
    /** The server refused the login: it ended, or the computers were reset. */
    expired?: boolean;
    plan?: string;
    status?: string;
    trialDaysLeft?: number;
  };
  setup?: { clis: CliCheck[]; health: HealthItem[] };
  /** The last 50 things that happened, oldest first. */
  activity: ActivityEntry[];
  /** The latest message between two sessions. */
  lastMessage?: MessageEvent;
  /**
   * The background service, from the connection's handshake. Absent until connected. `startedAt` is
   * absent from older daemons. `heldStopped`: the person stopped it here, so the app does not start
   * it again by itself.
   */
  service?: { version?: string; startedAt?: string; heldStopped?: boolean };
  /** A newer Conveno on npm. `installed` once the update ran: the new one starts on the next open. */
  update?: { current: string; latest: string; installed?: boolean };
}

/** What `installUpdate` came to. */
export type UpdateOutcome =
  | { kind: "done" }
  /** `still`: the version that is installed. `command` is empty when there is nothing to run. */
  | { kind: "failed"; reason: string; command: string; still?: string }
  /** Conveno cannot tell how it was installed: the person runs `command`. */
  | { kind: "manual"; command: string };

export interface WorkerModelsData {
  /** The chosen CLIs that can run in the background, with the name to show. */
  clis: { cli: CliKind; name: string }[];
  choices: Partial<Record<CliKind, WorkerModelChoice>>;
  menus: ModelMenus;
}

export type ModelMenuProbe = { ok: true; menu: ModelMenu } | { ok: false; message: string };

/** What a helper last answered, whole. */
export interface HelperAnswer {
  text: string;
  outcome: TurnOutcome;
  at: string;
}

/** Everything the screens can do. Each returns when the daemon has answered. */
export interface AppActions {
  send(to: string, text: string): Promise<void>;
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
    access?: "read" | "edit" | "full";
    /** The tool's own model name. Default: what Helper models says, else the tool's own. */
    model?: string;
    /** The tool's own effort name. Default: what Helper models says, else the tool's own. */
    effort?: string;
  }): Promise<{ sessionId?: string; name?: string }>;
  /** Can a helper open in a terminal window on this computer (a terminal program is there). */
  canOpenWindow(): boolean;
  /** The folder a new helper works in, as shown (`~` for the home folder). */
  workFolder(): string;
  /**
   * Check a folder a person typed (`~` is the home folder, a relative path is from the folder the
   * app opened in) and return its full path. Throws with a plain reason when it is not a folder.
   */
  resolveFolder(text: string): Promise<string>;
  /**
   * Let go of the background service before it is stopped from here: close the connection and
   * do not start it again by itself. Pair with `resumeService` once it should run again.
   */
  pauseService(): Promise<void>;
  /**
   * Connect to the background service again, starting it if it is not running. Throws with a plain
   * reason, and then it stays paused.
   */
  resumeService(): Promise<void>;
  /**
   * Stop a helper in the background (the daemon's `helper.stop`). Throws with a plain reason for
   * anything else (a window, another computer).
   */
  stop(sessionId: string): Promise<void>;
  /** The whole last answer of a helper, for its detail. Undefined while it has not answered. */
  lastAnswer(sessionId: string): Promise<HelperAnswer | undefined>;
  /** Read the whole setup check again. */
  getCheckup(): Promise<Checkup>;
  refreshSetup(): Promise<void>;
  /** What `applyFix` would change, without changing anything. */
  planFix(fixId: string): Promise<FixPlan>;
  applyFix(fixId: string): Promise<void>;
  getExtras(): Promise<Extras>;
  setHelpers(on: boolean): Promise<void>;
  /**
   * The new computer starts asking its linked computers. `onView` gets every change of the link;
   * it ends with `done` or `failed`. Throws with a plain reason when it cannot start.
   */
  startLink(onView: (v: LinkView) => void): Promise<void>;
  /** Yes or No on the number. No, and cancel, stops the link at any step. */
  answerLink(accept: boolean): Promise<void>;
  /** Stop following the link on this screen. */
  stopLink(): void;
  /** Answer a new computer's request on this linked computer. */
  answerRequest(requestId: string, answer: "check" | "notme" | "yes" | "no"): Promise<LinkRequest>;
  /** End the hold on a computer that was linked from the web, here and on the others. */
  keepDevice(deviceId: string): Promise<void>;
  /**
   * Web approval: `start` opens the setup page in the browser, `add` adds the passkey that came
   * back (`id` is its setup's ticket), `remove` turns it off (`id` is the approver). Throws with
   * a plain reason.
   */
  webApproval(action: "status" | "start" | "add" | "remove", id?: string): Promise<WebApprovalNow>;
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
  /** Open the billing page in the browser, going straight to the Pro checkout. */
  getPro(): Promise<void>;
  /** What background helpers may do, as saved (the defaults when never chosen). */
  getWorkerAccess(): Promise<WorkerAccessChoice>;
  setWorkerAccess(choice: WorkerAccessChoice): Promise<void>;
  /** How much the sessions may do by themselves, as saved (the defaults when never chosen). */
  getLimits(): Promise<LimitsChoice>;
  setLimits(choice: LimitsChoice): Promise<void>;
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
  /** Install this version the way this Conveno was installed. `onLine` gets progress lines. */
  installUpdate(version: string, onLine?: (line: string) => void): Promise<UpdateOutcome>;
  /**
   * Read the account and the other computers again, such as after signing in or out. With
   * `signedIn`, the service reads the new sign-in even when the plan looks unchanged.
   */
  refreshAccount(o?: { signedIn?: boolean }): Promise<void>;
}

export interface Store {
  getState(): AppState;
  subscribe(listener: () => void): () => void;
  actions: AppActions;
  /** The clock the screens read, in epoch milliseconds. Default: the system's. */
  now?(): number;
  close(): Promise<void>;
}
