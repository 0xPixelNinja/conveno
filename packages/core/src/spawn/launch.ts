import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { updateSpawnRecord } from "./registry.js";

/**
 * What a spawned terminal runs: the CLI to start and where. It travels in a file, so the task
 * text never sits on a terminal's command line (no quoting layers, nothing in `ps`).
 */
export interface LaunchSpec {
  file: string;
  args: string[];
  windowsVerbatimArguments?: true;
  cwd: string;
  /** Terminal title, the session name. */
  title: string;
  /** Spawn record to stamp with this runner's pid, so the new session can be matched to it. */
  record: string;
  /** A variable this runner fills with a fresh random token for the CLI (`windowTokenEnv`). */
  tokenEnv?: string;
}

export const encodeLaunchSpec = (s: LaunchSpec): string => `${JSON.stringify(s)}\n`;

export function decodeLaunchSpec(text: string): LaunchSpec {
  const v: unknown = JSON.parse(text);
  if (typeof v !== "object" || v === null) throw new Error("The launch file is not an object.");
  const o = v as Record<string, unknown>;
  const str = (k: string): string => {
    const x = o[k];
    if (typeof x !== "string" || x === "") throw new Error(`The launch file has no "${k}".`);
    return x;
  };
  if (!Array.isArray(o.args) || !o.args.every((a) => typeof a === "string")) {
    throw new Error('The launch file has no "args".');
  }
  return {
    file: str("file"),
    args: o.args as string[],
    ...(o.windowsVerbatimArguments === true ? { windowsVerbatimArguments: true as const } : {}),
    cwd: str("cwd"),
    title: str("title"),
    record: str("record"),
    ...(typeof o.tokenEnv === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(o.tokenEnv)
      ? { tokenEnv: o.tokenEnv }
      : {}),
  };
}

/**
 * Hands the window's token and the CLI's process id to the daemon (`wake.token`). Resolves to a
 * function that ends the hand-over, called once the CLI has exited.
 */
export type GiveToken = (pid: number, token: string) => Promise<() => Promise<void>>;

/**
 * Run the CLI a launch file describes, in this terminal, and return its exit code. The file is
 * deleted first: it holds the task. This is what `conveno spawn-run` does inside the new window.
 */
export async function runLaunchFile(path: string, giveToken?: GiveToken): Promise<number> {
  const spec = decodeLaunchSpec(readFileSync(path, "utf8"));
  rmSync(path, { force: true });
  updateSpawnRecord(spec.record, { pid: process.pid });
  // The title is a session name (letters, digits and . _ @ -), so it cannot carry an escape code.
  if (process.stdout.isTTY && /^[\w.@-]+$/.test(spec.title)) {
    process.stdout.write(`\u001b]0;${spec.title}\u0007`);
  }
  // A window opened from inside an ACP helper is a live session, whose hooks must run.
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => k !== "CONVENO_ACP_WORKER"),
  );
  // Made here, in the new window, so the token is never on a command line or on disk. The CLI
  // may remove it from its own environment (agy does), so the daemon gets it from here.
  const token = spec.tokenEnv ? randomBytes(32).toString("hex") : undefined;
  if (spec.tokenEnv && token !== undefined) env[spec.tokenEnv] = token;
  let given: Promise<(() => Promise<void>) | undefined> | undefined;
  const code = await new Promise<number>((resolve) => {
    const child = spawn(spec.file, spec.args, {
      cwd: spec.cwd,
      stdio: "inherit",
      env,
      ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    child.once("error", (e) => {
      process.stderr.write(`Could not start ${spec.file}: ${e.message}\n`);
      resolve(127);
    });
    child.once("exit", (code, signal) => resolve(code ?? (signal ? 128 : 1)));
    if (giveToken && token !== undefined && child.pid !== undefined) {
      given = giveToken(child.pid, token).catch(() => undefined);
    }
  });
  await (await given)?.().catch(() => undefined);
  return code;
}

/** Write a launch file readable by the owner only. */
export function writeLaunchFile(path: string, spec: LaunchSpec): void {
  writeFileSync(path, encodeLaunchSpec(spec), { mode: 0o600 });
}
