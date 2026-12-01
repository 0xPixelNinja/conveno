import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CLI_KINDS, type CliKind } from "@conveno/protocol";

/**
 * Choices the user made, kept in `<data dir>/settings.json` (`dataPaths(...).settings`). A key
 * that is absent means the user was never asked.
 */
export interface Settings {
  /**
   * May ACP workers fetch the Codex and Claude adapters on demand with `npx -y <pkg>@<version>`.
   * Set by `conveno init`.
   */
  acpAdapterNpx?: boolean;
  /**
   * The CLI that should be the lead when it starts and nobody leads. Set by `conveno setup --lead`.
   */
  leadCli?: CliKind;
}

/** Read the settings. A missing, unreadable or malformed file gives no settings. */
export function readSettings(path: string): Settings {
  try {
    const v: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof v !== "object" || v === null) return {};
    const o = v as Record<string, unknown>;
    return {
      ...(typeof o.acpAdapterNpx === "boolean" ? { acpAdapterNpx: o.acpAdapterNpx } : {}),
      ...(typeof o.leadCli === "string" && (CLI_KINDS as readonly string[]).includes(o.leadCli)
        ? { leadCli: o.leadCli as CliKind }
        : {}),
    };
  } catch {
    return {};
  }
}

/** Merge a change into the settings file, mode 0600. */
export function writeSettings(path: string, patch: Settings): void {
  let current: Record<string, unknown> = {};
  try {
    const v: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof v === "object" && v !== null && !Array.isArray(v)) {
      current = v as Record<string, unknown>;
    }
  } catch {
    // No file yet, or one we cannot read: start again.
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify({ ...current, ...patch }, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows has no POSIX modes.
  }
}
