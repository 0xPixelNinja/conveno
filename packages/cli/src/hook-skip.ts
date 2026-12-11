// Imports nothing: `bin.ts` loads this before anything else, so a hook that has nothing to do
// exits without loading the daemon client, the adapters or zod.

/**
 * Whether `conveno <argv>` is a hook that must exit 0 at once, with no output:
 * - an ACP helper's agent (`CONVENO_ACP_WORKER`, set by the ACP host): the host drives its turns
 *   and delivery itself, and a hook's process walk could reach the session that started it instead;
 * - Claude hooks run by Grok, which imports `~/.claude/settings.json` and sets `GROK_HOOK_EVENT`
 *   on every hook process. Claude Code never sets it. Grok's own hooks (`hook grok ...`) still run.
 */
export function hookSkipped(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (argv[0] !== "hook") return false;
  if (env.CONVENO_ACP_WORKER) return true;
  return argv[1] === "claude" && Boolean(env.GROK_HOOK_EVENT);
}
