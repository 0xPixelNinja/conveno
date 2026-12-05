import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { posix, win32 } from "node:path";
import { parseCmdShimTarget } from "../shim-target.js";
import {
  cmdShimPlan,
  type Env,
  type IsFile,
  resolveWindowsCommand,
  type SpawnPlan,
} from "../win-spawn.js";

/** Stable reasons a start is refused. The app words them itself; the CLI prints `message` and `fix`. */
export type SpawnErrorCode =
  | "outside-home"
  | "adapter-missing"
  | "no-npx"
  | "acp-missing"
  | "no-window";

/** Why a CLI cannot be started the way the caller asked. The message is shown to the user. */
export class SpawnError extends Error {
  constructor(
    message: string,
    /** What to do about it. */
    readonly fix?: string,
    /** A stable reason, so the app can say it in its own words. */
    readonly code?: SpawnErrorCode,
  ) {
    super(message);
    this.name = "SpawnError";
  }
}

const isExecutableFile: IsFile = (path) => {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

const pathOf = (env: Env): string =>
  Object.entries(env).find(([k]) => k.toLowerCase() === "path")?.[1] ?? "";

/**
 * Find a program on PATH. On Windows with the rules of cmd.exe (PATHEXT), elsewhere the first
 * executable file. Undefined when there is none.
 */
export function findOnPath(
  name: string,
  env: Env,
  platform: string = process.platform,
  isFile?: IsFile,
): string | undefined {
  if (platform === "win32") return resolveWindowsCommand(name, env, isFile);
  const check = isFile ?? isExecutableFile;
  for (const dir of pathOf(env).split(":")) {
    if (!dir) continue;
    const candidate = posix.join(dir, name);
    if (check(candidate)) return candidate;
  }
  return undefined;
}

export interface CommandIo {
  isFile: IsFile;
  readFile(path: string): string | undefined;
}

const defaultIo: CommandIo = {
  isFile: (p) => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  },
  readFile: (p) => {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return undefined;
    }
  },
};

/**
 * What to execute for `program args...`, where `program` is a path found by `findOnPath`.
 *
 * Elsewhere than Windows that is the program itself. On Windows a `.exe` runs as it is. An npm or
 * pnpm `.cmd` shim runs the script it names with node, because a command line that goes through
 * cmd.exe cannot carry a line break, and a task often has several lines. A `.cmd` that is not a
 * node shim goes through cmd.exe with the repo's quoting, and a task with a line break is
 * refused there, since cmd.exe would cut the line at the break.
 */
export function planProgram(
  program: string,
  args: string[],
  opts: { platform?: string; env?: Env; io?: CommandIo; nodePath?: string } = {},
): SpawnPlan {
  const platform = opts.platform ?? process.platform;
  if (platform !== "win32") return { file: program, args };
  const env = opts.env ?? process.env;
  const io = opts.io ?? defaultIo;
  const ext = win32.extname(program).toLowerCase();
  if (ext !== ".cmd" && ext !== ".bat") return { file: program, args };

  const text = io.readFile(program);
  const target = text === undefined ? undefined : parseCmdShimTarget(text);
  if (target) {
    const dir = win32.dirname(program);
    const script = win32.resolve(dir, target);
    const own = win32.join(dir, "node.exe");
    const node = io.isFile(own)
      ? own
      : (resolveWindowsCommand("node", env, io.isFile) ?? opts.nodePath ?? process.execPath);
    return { file: node, args: [script, ...args] };
  }
  if (args.some((a) => /[\r\n]/.test(a))) {
    throw new SpawnError(
      `${win32.basename(program)} is a batch file, and Windows cannot pass a line break through one.`,
      "Use a one-line task, or put the details in a file and name it in the task.",
    );
  }
  return cmdShimPlan(program, args, env);
}
