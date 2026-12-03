// Every CLI's adapter, by id. The one place the CLI imports the adapter packages to run them; the
// rest of what Conveno knows about a CLI is its descriptor in core/src/clis.
import antigravityAdapter from "@conveno/adapter-antigravity";
import claudeAdapter from "@conveno/adapter-claude";
import codexAdapter from "@conveno/adapter-codex";
import grokAdapter from "@conveno/adapter-grok";
import opencodeAdapter from "@conveno/adapter-opencode";
import { type Adapter, CLI_DESCRIPTORS } from "@conveno/core";
import type { CliKind } from "@conveno/protocol";

export const ADAPTERS = {
  claude: claudeAdapter,
  codex: codexAdapter,
  opencode: opencodeAdapter,
  antigravity: antigravityAdapter,
  grok: grokAdapter,
} satisfies Record<CliKind, Adapter>;

/** The adapters in the order the descriptors list the CLIs. */
export const adapterList = (): Adapter[] => CLI_DESCRIPTORS.map((d) => ADAPTERS[d.id]);
