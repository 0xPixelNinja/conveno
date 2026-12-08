import { spawn } from "node:child_process";

/**
 * Starting the daemon on Windows outside every job object.
 *
 * A tool's MCP server or hook that starts the daemon puts it in that tool's job. Antigravity runs
 * commands and MCP servers in a job with KILL_ON_JOB_CLOSE and no breakaway, and other tools or
 * Windows Terminal and OpenSSH sessions may too, so closing that window killed the daemon and
 * every other window lost its wake-ups. A process that WMI creates (`Win32_Process.Create`) is
 * a child of the WMI service, in no job of ours, so it outlives the window that asked for it.
 */

export interface WmiStart {
  /** Process id of the `cmd.exe` that wraps the daemon (it ends when the daemon ends). */
  pid: number;
}

/** Characters cmd.exe would act on inside the quoted command, or that cannot be quoted. */
const UNSAFE = /[%^!"\r\n\0]/;

/** True when `value` can be put inside double quotes in a `cmd.exe /c` line unchanged. */
export function cmdSafe(value: string): boolean {
  return !UNSAFE.test(value);
}

/**
 * The command line WMI runs: cmd.exe appends the daemon's output to `logPath`, so a crash at
 * startup is still caught. `/s` strips the one outer pair of quotes. Undefined when a path holds
 * a character cmd.exe would read as something else; the caller then starts the daemon directly.
 */
export function wmiCommandLine(node: string, entry: string, logPath: string): string | undefined {
  if (![node, entry, logPath].every(cmdSafe)) return undefined;
  return `cmd.exe /d /s /c ""${node}" "${entry}" >>"${logPath}" 2>&1"`;
}

const PS = [
  "$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json",
  "$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ EnvironmentVariables = [string[]]$p.vars; ShowWindow = [uint16]0 }",
  "$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $p.cmd; CurrentDirectory = $p.cwd; ProcessStartupInformation = $si }",
  "if ($r.ReturnValue -eq 0) { [Console]::Out.Write($r.ProcessId) }",
  "exit $r.ReturnValue",
].join("\n");

/** What `runPowerShell` gets and gives back; replaced in tests. */
export type PowerShellRun = (
  script: string,
  stdin: string,
  timeoutMs: number,
) => Promise<{ code: number | null; stdout: string }>;

export const runPowerShell: PowerShellRun = (script, stdin, timeoutMs) =>
  new Promise((resolve) => {
    let out = "";
    let done = false;
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout: out });
    };
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
    );
    const timer = setTimeout(() => {
      child.kill();
      finish(null);
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString("utf8");
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code));
    child.stdin.on("error", () => undefined);
    child.stdin.end(stdin);
  });

export interface WmiStartOptions {
  node: string;
  entry: string;
  logPath: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  timeoutMs?: number;
  run?: PowerShellRun;
}

/**
 * Start `node entry` through WMI, with no console window and the caller's environment (a process
 * WMI creates would otherwise get the WMI service's). Undefined when WMI could not do it; the
 * caller falls back to a plain detached start.
 */
export async function startViaWmi(o: WmiStartOptions): Promise<WmiStart | undefined> {
  const cmd = wmiCommandLine(o.node, o.entry, o.logPath);
  if (cmd === undefined) return undefined;
  const vars: string[] = [];
  for (const [k, v] of Object.entries(o.env)) {
    if (v !== undefined && k !== "" && !k.startsWith("=")) vars.push(`${k}=${v}`);
  }
  const payload = Buffer.from(JSON.stringify({ vars, cmd, cwd: o.cwd })).toString("base64");
  try {
    const r = await (o.run ?? runPowerShell)(PS, payload, o.timeoutMs ?? 20_000);
    if (r.code !== 0) return undefined;
    const pid = Number(r.stdout.trim());
    return Number.isInteger(pid) && pid > 0 ? { pid } : undefined;
  } catch {
    return undefined;
  }
}
