// A window's own wake that the daemon runs for it, for a CLI whose window can only be woken with
// what it gives the agent's shell (Antigravity: agy's language server address and a CSRF token).
// The window hands that over with `wake.host`; the daemon keeps it in memory only and passes it to
// the host the process that starts the daemon gave it, like wakers and observers.

/** What the window handed over. `env` holds a secret: never log it or write it anywhere. */
export interface HostedWakeRequest {
  /** The CLI's own id for the conversation (`Session.nativeId`). */
  nativeId: string;
  /** The CLI's executable that wakes the conversation. */
  exe: string;
  /** The variables the CLI gave the agent's shell that the wake needs. */
  env: Readonly<Record<string, string>>;
  /** The window's process: the wake ends when it exits. */
  hostPid?: number;
  /**
   * The token the program that started the window gave its CLI (`wake.token`), when it handed one
   * over for `hostPid`. A secret like `env`.
   */
  token?: string;
  /**
   * `hostPid` is an `agy remote-control serve` process that holds many chats: this wake is for one
   * of them and never follows the window to another conversation.
   */
  serve?: true;
}

/** How a hosted wake reaches the daemon it runs in. */
export interface HostedWakeIo {
  /** The daemon's own socket and data directory, to connect to it as a client. */
  socketPath: string;
  dataDir: string;
  /** A line for the daemon log. Never pass anything from `env`. */
  log(line: string): void;
  /**
   * The wake found its route stale (refused, token rejected, conversation unknown, or sends that
   * kept failing) and is ending: a short reason the session's status shows. Never a secret.
   */
  stale?(reason: string): void;
}

export interface HostedWake {
  /** Stop it. `done` settles once it has. */
  stop(): void;
  /** Settles when the wake ended, by itself or after `stop`. */
  done: Promise<void>;
  /**
   * Look at the route again now: a hook of the host arrived, or its MCP server registered again
   * (the host may have restarted its server inside the same process).
   */
  refresh?(): void;
}

/** A serve host's route as its own source of truth gives it. `env` holds a secret. */
export interface ServeRoute {
  exe: string;
  env: Record<string, string>;
  /** The server instance (agy: `cli-server.json`'s `startedAt`). Not a secret. */
  instance: string;
}

export interface DaemonWakeHost {
  /**
   * The only file names `exe` may have (lower case, with no folder), such as `agy` and `agy.exe`.
   * The daemon runs no other program for a window: any client of it can send `wake.host`.
   */
  exeNames: readonly string[];
  /** Undefined when the request cannot reach the window (no token). */
  start(req: HostedWakeRequest, io: HostedWakeIo): HostedWake | undefined;
  /**
   * The route of serve host `hostPid` from the CLI's own record (agy: `cli-server.json`), when it
   * names that process and the process is alive. Lets the daemon wake a serve chat with no relay
   * hand-over. Never throws.
   */
  resolveServe?(hostPid: number): Promise<ServeRoute | undefined>;
}
