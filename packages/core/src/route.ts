// Routes: how a wake reaches a CLI's own server (an address and a token, a socket). A route can go
// stale while its process lives on: agy restarts its language server inside the same pid on a
// self-update, with a new port. So a route carries a fingerprint, is re-resolved from the CLI's own
// source of truth when that changes, and a send that fails the way a stale route fails (refused,
// 401/403, unknown conversation) re-resolves and retries once before the wake gives up and says why.

import { defaultProcessIo, type ProcessIo } from "./process-info.js";

/** What identifies one instance of a route. Two routes with equal fingerprints are the same. */
export interface RouteFingerprint {
  pid: number;
  /** When the process started, where cheap to read (Linux), so a reused pid is told apart. */
  startTime?: string;
  /** The server instance inside the process: a `startedAt`, a log file. Never a secret. */
  instance?: string;
}

export type RouteState =
  | { state: "live" }
  | { state: "stale"; reason: string }
  | { state: "unreachable"; reason: string };

/** How a call over a route failed. `refused`, `unauthorized` and `not_found` mean stale. */
export type RouteFailure = "refused" | "unauthorized" | "not_found" | "other";

export const isStaleFailure = (f: RouteFailure): boolean => f !== "other";

/**
 * What a failed call printed, read for why it failed. A refused connection shows on either stream.
 * An answer about the conversation or the token is agy's reply on stdout (an error printed by the
 * shell or the OS, such as "command not found", is neither).
 */
export function classifyRouteFailure(stdout: string, stderr = ""): RouteFailure {
  if (/\bNotFound\b|\b(?:trajectory|conversation)\b[^\n]*\bnot[ _]found/i.test(stdout)) {
    return "not_found";
  }
  if (
    /connection refused|ECONNREFUSED|actively refused|connect: no such file/i.test(
      `${stdout}\n${stderr}`,
    )
  ) {
    return "refused";
  }
  if (
    /\bcode = (?:PermissionDenied|Unauthenticated)\b|\b(?:HTTP|status(?: code)?)[: =]*40[13]\b|\b40[13] (?:Unauthorized|Forbidden)\b|invalid csrf token/i.test(
      stdout,
    )
  ) {
    return "unauthorized";
  }
  return "other";
}

export const sameFingerprint = (a: RouteFingerprint, b: RouteFingerprint): boolean =>
  a.pid === b.pid &&
  (a.startTime === undefined || b.startTime === undefined || a.startTime === b.startTime) &&
  a.instance === b.instance;

/** Field 22 of `/proc/<pid>/stat` (start time in clock ticks after boot). */
export function procStartTime(stat: string): string | undefined {
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  // Fields after `(comm)` start at field 3, so field 22 is index 19.
  const v = fields[19];
  return v !== undefined && /^\d+$/.test(v) ? v : undefined;
}

/**
 * When process `pid` started, as an opaque string to compare. Linux only (one small file read);
 * undefined elsewhere or when it cannot be read, and a fingerprint then holds the pid alone.
 */
export async function processStartTime(
  pid: number,
  io: Pick<ProcessIo, "platform" | "readFile"> = defaultProcessIo,
): Promise<string | undefined> {
  if (io.platform !== "linux") return undefined;
  try {
    return procStartTime(await io.readFile(`/proc/${pid}/stat`));
  } catch {
    return undefined;
  }
}

export interface Resolved<T> {
  value: T;
  fingerprint: RouteFingerprint;
}

/**
 * One route, kept current. `refresh` asks the source of truth again and says whether the route
 * changed; `markStale` and `markLive` keep the state a status can show.
 */
export function routeTracker<T>(resolve: () => Promise<Resolved<T> | undefined>) {
  let current: Resolved<T> | undefined;
  let state: RouteState = { state: "unreachable", reason: "not resolved yet" };
  return {
    get current(): Resolved<T> | undefined {
      return current;
    },
    get state(): RouteState {
      return state;
    },
    /** Take `r` as the route (the one handed over), without asking the source. */
    set(r: Resolved<T>): void {
      current = r;
      state = { state: "live" };
    },
    /** Ask the source again. True when it gave a route whose fingerprint differs. */
    async refresh(): Promise<boolean> {
      let next: Resolved<T> | undefined;
      try {
        next = await resolve();
      } catch {
        next = undefined;
      }
      if (next === undefined) return false;
      const changed =
        current === undefined || !sameFingerprint(current.fingerprint, next.fingerprint);
      current = next;
      if (changed) state = { state: "live" };
      return changed;
    },
    markStale(reason: string): void {
      state = { state: "stale", reason };
    },
    markUnreachable(reason: string): void {
      state = { state: "unreachable", reason };
    },
    markLive(): void {
      state = { state: "live" };
    },
  };
}

export type RouteTracker<T> = ReturnType<typeof routeTracker<T>>;
