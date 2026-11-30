import {
  formatPermissionDecision,
  type HookContext,
  type HookOutput,
  PERMISSION_HOOK_TIMEOUT_SECONDS,
  type PermissionCallInput,
  relayPermission,
} from "@conveno/core";

/**
 * EXPERIMENTAL permission relay for Claude Code. The `PermissionRequest` hook runs when Claude
 * Code is about to ask the user for permission; printing no decision leaves the normal prompt in
 * place, and printing `behavior: allow` or `deny` answers it. See
 * https://code.claude.com/docs/en/hooks#permissionrequest and its decision control section.
 */
export const PERMISSION_EVENT = "PermissionRequest";

/** Seconds, in the hook config: longer than the relay's own wait, so Claude never cuts it first. */
export const PERMISSION_TIMEOUT_SECONDS = PERMISSION_HOOK_TIMEOUT_SECONDS;

const EMPTY: HookOutput = { stdout: "", exitCode: 0 };

const asObject = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const text = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** Claude's tools that touch one file, and the `tool_input` field naming it. */
const FILE_FIELD: Record<string, string> = {
  Edit: "file_path",
  Write: "file_path",
  MultiEdit: "file_path",
  NotebookEdit: "notebook_path",
};

/** The request in the shape the relay takes, or null when the hook input is not one. */
export function callFromInput(input: unknown): PermissionCallInput | null {
  const body = asObject(input);
  const tool = text(body.tool_name);
  if (!tool) return null;
  const toolInput = asObject(body.tool_input);
  const call: PermissionCallInput = { tool };
  const command = text(toolInput.command);
  if (command) call.command = command;
  const file = text(toolInput[FILE_FIELD[tool] ?? ""]);
  if (file) call.paths = [file];
  const description = text(toolInput.description);
  if (description) call.description = description;
  const cwd = text(body.cwd);
  if (cwd) call.cwd = cwd;
  return call;
}

/** Never throws. No output means Claude Code shows its own prompt. */
export async function permissionHook(input: unknown, ctx: HookContext): Promise<HookOutput> {
  const call = callFromInput(input);
  if (!call) return EMPTY;
  const decision = await relayPermission(ctx, call);
  if (!decision) return EMPTY;
  return { stdout: formatPermissionDecision(decision, PERMISSION_EVENT), exitCode: 0 };
}
