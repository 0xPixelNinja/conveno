import { statSync } from "node:fs";

/**
 * This user's runtime folder from the system, `/run/user/<uid>` on Linux, when it exists and is
 * theirs. The socket path falls back to it when `XDG_RUNTIME_DIR` is unset, as in a tmux or cron
 * started by a system service, so those processes find the service systemd started.
 */
export function systemRuntimeDir(platform: string = process.platform): string | undefined {
  if (platform !== "linux") return undefined;
  const uid = process.getuid?.();
  if (uid === undefined) return undefined;
  const dir = `/run/user/${uid}`;
  try {
    const s = statSync(dir);
    return s.isDirectory() && s.uid === uid ? dir : undefined;
  } catch {
    return undefined;
  }
}
