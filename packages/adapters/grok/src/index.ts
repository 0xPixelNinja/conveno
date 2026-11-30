import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type Adapter,
  type AdapterEnv,
  type ConfigChange,
  type Detection,
  type HookOutput,
  parseCliVersion,
} from "@conveno/core";
import {
  addConfig,
  hasRule,
  matchesSpec,
  parseToml,
  RULE_PATTERN,
  removeConfig,
  SERVER_NAME,
  type ServerSpec,
  serverOf,
} from "./toml.js";

/** `$GROK_HOME`, else `~/.grok` (`%USERPROFILE%\.grok` on Windows). */
const grokDir = (env: AdapterEnv): string => env.env.GROK_HOME || join(env.home, ".grok");
const configPath = (env: AdapterEnv): string => join(grokDir(env), "config.toml");

async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

const specOf = (env: AdapterEnv): ServerSpec => {
  const [command = "conveno", ...args] = [...env.conveno.command, "mcp", "--cli", "grok"];
  return { command, args };
};

async function detect(env: AdapterEnv): Promise<Detection> {
  const configPaths = [configPath(env)];
  try {
    const r = await env.exec("grok", ["--version"]);
    if (r.code !== 0) return { installed: false, configPaths };
    const version = parseCliVersion(r.stdout);
    return { installed: true, binary: "grok", ...(version ? { version } : {}), configPaths };
  } catch {
    return { installed: false, configPaths };
  }
}

async function plan(env: AdapterEnv): Promise<ConfigChange[]> {
  const path = configPath(env);
  const before = await readIfExists(path);
  const doc = parseToml(path, before ?? "");
  const spec = specOf(env);
  const server = serverOf(doc);
  const serverOk = matchesSpec(server, spec);
  if (serverOk && hasRule(doc)) return [];
  return [
    {
      component: "mcp",
      kind: server ? "update" : "add",
      path,
      before,
      after: addConfig(path, before ?? "", spec),
      description: `Register the "${SERVER_NAME}" MCP server (conveno mcp --cli grok) and allow its tools (permission rule MCPTool(${RULE_PATTERN})).`,
    },
  ];
}

async function uninstallPlan(env: AdapterEnv): Promise<ConfigChange[]> {
  const path = configPath(env);
  const before = await readIfExists(path);
  if (before === null) return [];
  const doc = parseToml(path, before);
  if (!serverOf(doc) && !hasRule(doc)) return [];
  return [
    {
      component: "mcp",
      kind: "remove",
      path,
      before,
      after: removeConfig(path, before),
      description: `Remove the "${SERVER_NAME}" MCP server and its permission rule.`,
    },
  ];
}

/**
 * Grok has no hook that can add text to the next prompt: `UserPromptSubmit` and `SessionStart`
 * output cannot inject context. Messages reach a Grok session through the `inbox` tool, so there is
 * nothing to print here.
 */
async function hook(): Promise<HookOutput> {
  return { stdout: "", exitCode: 0 };
}

export const grokAdapter: Adapter = {
  cli: "grok",
  displayName: "Grok",
  deliveryTier: "inbox",
  detect,
  plan,
  uninstallPlan,
  hook,
};

export default grokAdapter;
