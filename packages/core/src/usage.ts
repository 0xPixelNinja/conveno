import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { CliKind } from "@conveno/protocol";
import { dataPaths } from "./paths.js";
import { writePrivateFileSync } from "./private-file.js";
import { readSettings, writeSettings } from "./settings.js";
import type { Env } from "./win-spawn.js";

/**
 * Anonymous usage data. One POST per event to the account server, with a fixed set of fields
 * (see README, "Usage data"). Nothing here reads a name, folder, message, model or account id.
 * Every send is fire and forget: 2 s timeout, no retry, silent when offline, never throws.
 */

export const USAGE_URL = "https://api.conveno.dev/v1/usage";
const TIMEOUT_MS = 2000;

export const NOTICE_INTRO = "By using Conveno you agree to:";
export const NOTICE_LINKS = [
  "Terms    https://conveno.dev/terms",
  "Privacy  https://conveno.dev/privacy",
] as const;
export const USAGE_NOTICE =
  "By using Conveno you agree to the Terms and Privacy Policy: https://conveno.dev/terms and https://conveno.dev/privacy";

/** Known failures. Anything else is `unknown`. */
export const ERROR_CODES = [
  "daemon_start_failed",
  "hook_install_failed",
  "cli_not_found",
  "relay_auth_failed",
  "config_parse_failed",
  "unknown",
] as const;
export type UsageErrorCode = (typeof ERROR_CODES)[number];
export type UsageErrorWhere = "setup" | "daemon" | "mcp" | "hook" | "relay" | "login" | "tui";

export type UsageMode = "off" | "debug" | "on";

const CI_VARS = [
  "CI",
  "GITHUB_ACTIONS",
  "GITLAB_CI",
  "BUILDKITE",
  "CIRCLECI",
  "JENKINS_URL",
  "TF_BUILD",
  "TEAMCITY_VERSION",
  "CODEBUILD_BUILD_ID",
];

/** Which switch wins: off, debug (print, send nothing) or on. Environment only. */
export function usageMode(env: Env): UsageMode {
  const dnt = env.DO_NOT_TRACK;
  if (dnt !== undefined && dnt !== "" && dnt !== "0" && dnt.toLowerCase() !== "false") return "off";
  const t = env.CONVENO_TELEMETRY?.toLowerCase();
  if (t === "0" || t === "false" || t === "off") return "off";
  if (t !== "1" && CI_VARS.some((v) => env[v] !== undefined && env[v] !== "")) return "off";
  if (env.CONVENO_TELEMETRY_DEBUG === "1") return "debug";
  return "on";
}

/* ---------- buckets ---------- */

export const bucketSessions = (n: number): string =>
  n < 1 ? "0" : n === 1 ? "1" : n <= 3 ? "2-3" : n <= 7 ? "4-7" : n <= 15 ? "8-15" : "16+";
export const bucketMessages = (n: number): string =>
  n < 1 ? "0" : n < 10 ? "1-9" : n < 100 ? "10-99" : n < 1000 ? "100-999" : "1000+";
export const bucketSpawned = (n: number): string => (n < 1 ? "0" : n < 5 ? "1-4" : "5+");
export const bucketCount = (n: number): string => (n <= 1 ? "1" : n < 10 ? "2-9" : "10+");
export const bucketSecs = (s: number): string => (s < 30 ? "<30" : s <= 120 ? "30-120" : "120+");

export const osOf = (p: string): "darwin" | "linux" | "win32" | "other" =>
  p === "darwin" || p === "linux" || p === "win32" ? p : "other";
export const archOf = (a: string): "x64" | "arm64" | "other" =>
  a === "x64" || a === "arm64" ? a : "other";
export const channelOf = (version: string): "latest" | "next" | "other" =>
  /^\d+\.\d+\.\d+$/.test(version)
    ? "latest"
    : /^\d+\.\d+\.\d+-rc\.\d+$/.test(version)
      ? "next"
      : "other";

/* ---------- events ---------- */

export type UsageEvent =
  | {
      event: "daily";
      clis: CliKind[];
      sessions: string;
      messages: string;
      spawned: string;
      linked: "no" | "free" | "pro";
      tui: "yes" | "no";
    }
  | {
      event: "setup_done";
      result: "ok" | "partial" | "failed" | "cancelled";
      clis: CliKind[];
      secs: string;
    }
  | { event: "uninstall"; result: "ok" | "failed" }
  | {
      event: "error";
      code: UsageErrorCode;
      where: UsageErrorWhere;
      cli: CliKind | "none";
      n: string;
    };

/** The only keys an event may carry, besides the common ones. */
export const EVENT_FIELDS = {
  daily: ["clis", "sessions", "messages", "spawned", "linked", "tui"],
  setup_done: ["result", "clis", "secs"],
  uninstall: ["result"],
  error: ["code", "where", "cli", "n"],
} as const;
export const COMMON_FIELDS = ["event", "id", "v", "os", "arch", "node", "ch"] as const;

export interface UsageDeps {
  dataDir: string;
  env: Env;
  now(): Date;
  /** Conveno's version. */
  version: string;
  /** Default: the global fetch. */
  fetch?: typeof fetch;
  /** Default: this process's. */
  platform?: string;
  arch?: string;
  /** Like `process.version`. */
  nodeVersion?: string;
  /** Where debug lines go. Default: stderr. */
  debugOut?(line: string): void;
}

export interface Usage {
  /** Send one event. Never rejects. Await it only where the process is about to exit. */
  send(e: UsageEvent): Promise<void>;
  /**
   * Read the id now and return a sender that uses it later. For a process that removes its own
   * data before it sends (uninstall).
   */
  begin(): (e: UsageEvent) => Promise<void>;
  /** Send `daily`. The caller keeps it to one a day. Resolves true when it was due (sent, or printed in debug). */
  sendDaily(e: Extract<UsageEvent, { event: "daily" }>): Promise<boolean>;
  /** The current switch. `optOut` turns it to off. */
  mode(): UsageMode;
  /** A client said usage data is off in its environment: nothing more is sent by this process. */
  optOut(): void;
  /** Report a known failure: at most one per code per UTC day. */
  reportError(code: UsageErrorCode, where: UsageErrorWhere, cli?: CliKind): Promise<void>;
  /** The terms line was shown in this run, so sending may start in it. */
  noticeShownNow(): void;
  /** Look again at whether the terms line was shown (for a process that runs for a long time). */
  refreshNotice(): void;
}

const utcDay = (d: Date): string => d.toISOString().slice(0, 10);

export function createUsage(d: UsageDeps): Usage {
  const paths = dataPaths(d.platform ?? process.platform, d.dataDir);
  let mode = usageMode(d.env);
  // The notice counts when it was already shown before this run, or setup shows it in this run.
  let shown = mode === "on" && readSettings(paths.settings).usageNoticeShown !== undefined;

  // Without `create` (debug mode) nothing is written: a missing file gives no id yet.
  const secret = (create: boolean): string | undefined => {
    try {
      const v = readFileSync(paths.usageId, "utf8").trim();
      if (/^[0-9a-f]{32}$/.test(v)) return v;
    } catch {
      // No file yet.
    }
    if (!create) return undefined;
    const fresh = randomBytes(16).toString("hex");
    writePrivateFileSync(paths.usageId, `${fresh}\n`);
    return fresh;
  };

  const idOf = (create: boolean): string => {
    const s = secret(create);
    if (s === undefined) return "none-yet";
    return createHash("sha256")
      .update(`${s}:${d.now().toISOString().slice(0, 7)}`)
      .digest("hex")
      .slice(0, 16);
  };

  const body = (e: UsageEvent, id: string): Record<string, unknown> => {
    const fields = EVENT_FIELDS[e.event] as readonly string[];
    const out: Record<string, unknown> = {
      event: e.event,
      id,
      v: d.version,
      os: osOf(d.platform ?? process.platform),
      arch: archOf(d.arch ?? process.arch),
      node: Number.parseInt((d.nodeVersion ?? process.version).replace(/^v/, ""), 10) || 0,
      ch: channelOf(d.version),
    };
    for (const [k, v] of Object.entries(e)) if (fields.includes(k)) out[k] = v;
    // The server refuses a tool listed twice.
    if (Array.isArray(out.clis)) out.clis = [...new Set(out.clis)];
    return out;
  };

  // Known errors, at most one per code a day. The daemon keeps its counts apart (usage-state.json).
  type State = { errors?: Record<string, string> };
  const readState = (): State => {
    try {
      const v: unknown = JSON.parse(readFileSync(paths.usageErrors, "utf8"));
      return typeof v === "object" && v !== null ? (v as State) : {};
    } catch {
      return {};
    }
  };
  const writeState = (s: State): void => {
    try {
      writePrivateFileSync(paths.usageErrors, `${JSON.stringify(s)}\n`);
    } catch {
      // Not saved: at worst one more event today.
    }
  };

  const begin = (): ((e: UsageEvent) => Promise<void>) => {
    let id: string | undefined;
    try {
      if (mode === "debug") id = idOf(false);
      else if (mode === "on" && shown) id = idOf(true);
    } catch {
      // The id could not be read or saved: nothing is sent.
    }
    return async (e) => {
      try {
        // A client may have said "off" since `begin`.
        if (mode === "off" || id === undefined) return;
        if (mode === "debug") {
          (d.debugOut ?? ((l) => void process.stderr.write(`${l}\n`)))(JSON.stringify(body(e, id)));
          return;
        }
        if (!shown) return;
        await (d.fetch ?? fetch)(USAGE_URL, {
          method: "POST",
          headers: { "content-type": "application/json", "user-agent": `conveno/${d.version}` },
          body: JSON.stringify(body(e, id)),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        // Offline, refused or timed out: nothing to do.
      }
    };
  };
  const send = (e: UsageEvent): Promise<void> => begin()(e);

  return {
    send,
    begin,
    mode: () => mode,
    optOut: () => {
      mode = "off";
    },
    noticeShownNow: () => {
      if (mode === "on") shown = true;
    },
    refreshNotice: () => {
      if (mode === "on") shown = readSettings(paths.settings).usageNoticeShown !== undefined;
    },
    async sendDaily(e) {
      if (mode === "off" || (mode === "on" && !shown)) return false;
      try {
        await send(e);
        return true;
      } catch {
        return false;
      }
    },
    async reportError(code, where, cli) {
      if (mode === "off" || (mode === "on" && !shown)) return;
      try {
        const today = utcDay(d.now());
        if (mode === "on") {
          const s = readState();
          if (s.errors?.[code] === today) return;
          writeState({ ...s, errors: { ...s.errors, [code]: today } });
        }
        // Only the first one of the day is sent, so the count is always 1.
        await send({ event: "error", code, where, cli: cli ?? "none", n: bucketCount(1) });
      } catch {
        // Never throws.
      }
    },
  };
}

/**
 * Record that the terms line was shown. Nothing is written when telemetry is off or in debug
 * mode. Returns whether it was recorded.
 */
export function recordUsageNotice(
  d: Pick<UsageDeps, "dataDir" | "env" | "now" | "platform">,
): boolean {
  try {
    if (usageMode(d.env) !== "on") return false;
    const path = dataPaths(d.platform ?? process.platform, d.dataDir).settings;
    if (readSettings(path).usageNoticeShown !== undefined) return true;
    writeSettings(path, { usageNoticeShown: d.now().toISOString() });
    return true;
  } catch {
    return false;
  }
}

/** Is the terms line recorded as shown. */
export const usageNoticeRecorded = (d: Pick<UsageDeps, "dataDir" | "platform">): boolean =>
  readSettings(dataPaths(d.platform ?? process.platform, d.dataDir).settings).usageNoticeShown !==
  undefined;
