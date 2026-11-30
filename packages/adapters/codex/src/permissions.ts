import {
  formatPermissionDecision,
  type HookContext,
  type HookOutput,
  PERMISSION_HOOK_TIMEOUT_SECONDS,
  type PermissionCallInput,
  relayPermission,
} from "@conveno/core";

/**
 * EXPERIMENTAL permission relay for Codex. The `PermissionRequest` hook runs when Codex is about
 * to ask for approval; printing no decision lets the normal approval prompt continue, and
 * `behavior: allow` or `deny` decides it. Codex also reads `updatedInput`, `updatedPermissions`
 * and `interrupt` as errors for this event, so the relay never prints them. See
 * https://developers.openai.com/codex/hooks (PermissionRequest).
 */
export const PERMISSION_EVENT = "PermissionRequest";

/** Seconds, in the hook config: longer than the relay's own wait, so Codex never cuts it first. */
export const PERMISSION_TIMEOUT_SECONDS = PERMISSION_HOOK_TIMEOUT_SECONDS;

const EMPTY: HookOutput = { stdout: "", exitCode: 0 };

const asObject = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const text = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** Files an `apply_patch` envelope adds, updates, deletes or moves to. */
export function patchPaths(patch: string): string[] {
  const paths: string[] = [];
  for (const m of patch.matchAll(
    /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\s*$/gm,
  )) {
    if (m[1]) paths.push(m[1]);
  }
  return paths;
}

/** The request in the shape the relay takes, or null when the hook input is not one. */
export function callFromInput(input: unknown): PermissionCallInput | null {
  const body = asObject(input);
  const tool = text(body.tool_name);
  if (!tool) return null;
  const toolInput = asObject(body.tool_input);
  const call: PermissionCallInput = { tool };
  const command = text(toolInput.command);
  if (tool === "apply_patch") {
    // The command of an edit is the patch itself: the files it names are what the relay checks.
    call.paths = command ? patchPaths(command) : [];
  } else if (command) {
    call.command = command;
  }
  const description = text(toolInput.description);
  if (description) call.description = description;
  const cwd = text(body.cwd);
  if (cwd) call.cwd = cwd;
  return call;
}

/** Never throws. No output means Codex shows its own approval prompt. */
export async function permissionHook(input: unknown, ctx: HookContext): Promise<HookOutput> {
  const call = callFromInput(input);
  if (!call) return EMPTY;
  const decision = await relayPermission(ctx, call);
  if (!decision) return EMPTY;
  return { stdout: `${formatPermissionDecision(decision, PERMISSION_EVENT)}\n`, exitCode: 0 };
}
