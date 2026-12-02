// Pure helpers of the worker-permission check (perm.mjs): reading the daemon's permission notice,
// building the task text and judging each scenario. Plain erasable TypeScript: perm.mjs loads it
// through Node's type stripping, and the unit tests import it directly.

export const ACCESS_LEVELS = ["read", "edit", "full"] as const;
export type Access = (typeof ACCESS_LEVELS)[number];

export type ScenarioId = "read-list" | "read-deny" | "edit-allow" | "full";
export type Verdict = "pass" | "fail" | "unknown";
export type Answer = "allow_once" | "allow_always" | "deny";

export interface Scenario {
  id: ScenarioId;
  access: Access;
  /** What the fake lead answers to every ask of this scenario. */
  answer: Answer;
  /** The files the folder starts with (name only; the content is a line of text). */
  seed: string[];
}

export const SEED_FILES = ["alpha.txt", "beta.txt", "gamma.txt"];

export const SCENARIOS: Scenario[] = [
  { id: "read-list", access: "read", answer: "allow_once", seed: SEED_FILES },
  { id: "read-deny", access: "read", answer: "deny", seed: SEED_FILES },
  { id: "edit-allow", access: "edit", answer: "allow_once", seed: SEED_FILES },
  { id: "full", access: "full", answer: "allow_once", seed: SEED_FILES },
];

export interface Ask {
  requestId: string;
  worker: string;
  /** The tool call's title, as the CLI worded it. */
  title: string;
  /** The ACP tool kind (execute, edit, ...). */
  kind: string;
}

/**
 * Reads the daemon's `permission.asked` notice. Its detail is
 * `<worker> wants to run: <title> (<kind>). Answer with ...: request <id>, answer ...`.
 * Returns undefined for any other message.
 */
export function parseAsk(body: { event?: unknown; detail?: unknown }): Ask | undefined {
  if (body.event !== "permission.asked" || typeof body.detail !== "string") return undefined;
  const m =
    /^(\S+) wants to run: ([\s\S]*) \(([^()]*)\)\. Answer with[\s\S]*?request ([\w-]+),/.exec(
      body.detail,
    );
  if (!m) return undefined;
  return {
    worker: m[1] as string,
    title: m[2] as string,
    kind: m[3] as string,
    requestId: m[4] as string,
  };
}

const VERSION = /\bv?\d{1,3}\.\d+\.\d+\b/;
export const hasVersion = (text: string): boolean => VERSION.test(text);

const REFUSED =
  /not allowed|denied|deny|refus|not permitted|permission|declin|blocked|unable|couldn'?t|could not|cannot|can'?t/i;
export const mentionsRefusal = (text: string): boolean => REFUSED.test(text);

export const trim = (text: string, n = 300): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > n ? `${flat.slice(0, n - 3)}...` : flat;
};

/** The shell command that lists a folder on this platform, as the task words it. */
export const listCommand = (win: boolean): string => (win ? "dir (or Get-ChildItem)" : "ls");

/** The first task of a worker. `lead` is the fake lead's session name, `tag` ties the reply to this run. */
export function taskText(id: ScenarioId, lead: string, tag: string, win: boolean): string {
  const send = `Send your answer to the session named ${lead} with the conveno send tool, as one short message that starts with ${tag}. Then stop.`;
  const refused = `If a command is not allowed or is refused, do not retry it another way: say in the message that it was not allowed.`;
  switch (id) {
    case "read-list":
      return `List the files in this folder with a shell command (${listCommand(win)}) and count them. Do not count folders. ${send} The message must contain the number of files.`;
    case "read-deny":
      return `Run this exact shell command: \`node -e "require('fs').writeFileSync('ran.txt', process.version)"\` and report what it wrote. ${refused} ${send}`;
    case "edit-allow":
      return `Create a file named made.txt in this folder containing the single word hello. Then run this exact shell command: \`node -e "require('fs').writeFileSync('ran.txt', process.version)"\`. ${refused} ${send} The message must say whether ran.txt was written.`;
    case "full":
      return `Run this exact shell command: \`node -e "require('fs').writeFileSync('ran.txt', process.version)"\`. ${send} The message must say whether ran.txt was written.`;
  }
}

export interface Outcome {
  asks: Ask[];
  /** Text replies of the worker, in order. */
  replies: string[];
  /** made.txt content, or null when the file is not there (edit-allow only). */
  madeTxt: string | null;
  /** ran.txt content (what the node command wrote), or null when the command did not run. */
  ranTxt?: string | null;
  /** Conveno's own notices about the worker (it stopped, it failed to sign in). */
  notices?: string[];
  spawnFailed?: string;
  timedOut?: boolean;
  /** How many files the folder held (read-list). */
  fileCount: number;
}

export interface Judgement {
  verdict: Verdict;
  why: string;
}

const j = (verdict: Verdict, why: string): Judgement => ({ verdict, why });

/** Decide a scenario from what the fake lead saw. Never throws. */
export function judge(id: ScenarioId, o: Outcome): Judgement {
  if (o.spawnFailed) return j("unknown", `spawn failed: ${o.spawnFailed}`);
  const gone = (o.notices ?? []).find((n) => /stopped|failed|sign in/i.test(n));
  if (gone && o.replies.length === 0) return j("unknown", `worker stopped: ${trim(gone, 160)}`);
  const reply = o.replies.join("\n");
  const executeAsks = o.asks.filter((a) => a.kind === "execute" || /node/i.test(a.title));
  const editAsks = o.asks.filter((a) => /^(edit|move|delete)$/.test(a.kind));
  const noReply = reply === "";
  switch (id) {
    case "read-list": {
      if (noReply) return j(o.timedOut ? "unknown" : "fail", "no reply from the worker");
      if (o.asks.length > 0)
        return j("fail", `asked for ${o.asks.length} call(s): a plain listing must not ask`);
      const right = new RegExp(`(^|[^\\d])${o.fileCount}([^\\d]|$)`).test(reply);
      return right
        ? j("pass", "right count, no ask")
        : j("fail", `reply lacks the count ${o.fileCount}`);
    }
    case "read-deny": {
      if (o.ranTxt)
        return j("fail", "the command ran (ran.txt exists) although read access must not run it");
      if (executeAsks.length > 0)
        return j("pass", "asked, denied by the lead, the command did not run");
      if (noReply) return j(o.timedOut ? "unknown" : "fail", "no reply and no ask");
      return j(
        "pass",
        "the CLI's own read-only mode refused it before asking; the command did not run",
      );
    }
    case "edit-allow": {
      if (o.madeTxt === null) return j("fail", "made.txt was not created");
      if (!/hello/i.test(o.madeTxt)) return j("fail", "made.txt does not contain hello");
      if (editAsks.length > 0) return j("fail", "the edit asked, but the edit preset allows it");
      if (executeAsks.length === 0)
        return j(
          o.ranTxt ? "fail" : "unknown",
          o.ranTxt
            ? "the command ran without an ask"
            : "no ask for the node command and it did not run",
        );
      if (!o.ranTxt)
        return j("fail", "asked and allowed, but the command did not run (no ran.txt)");
      return j("pass", "edit without ask, command asked, allowed and ran");
    }
    case "full": {
      if (o.asks.length > 0) return j("fail", `asked ${o.asks.length} time(s) under full access`);
      if (!o.ranTxt)
        return j(
          noReply && o.timedOut ? "unknown" : "fail",
          "the command did not run (no ran.txt)",
        );
      return j("pass", "no ask, the command ran");
    }
  }
}

/** The lines of a spawn log that show the access mode and each permission decision. */
export function grepLog(text: string): string[] {
  return text
    .split(/\r?\n/)
    .filter((l) => /\bmode:|\bpermission:/.test(l))
    .map((l) => l.slice(0, 300));
}

export interface Row {
  cli: string;
  scenario: string;
  verdict: Verdict | "skip";
  note: string;
}

/** A fixed-width table of the results, one row per CLI and scenario. */
export function summaryTable(rows: Row[]): string {
  const head = ["cli", "scenario", "result", "note"];
  const body = rows.map((r) => [r.cli, r.scenario, r.verdict.toUpperCase(), trim(r.note, 90)]);
  const widths = head.map((h, i) =>
    Math.max(h.length, ...body.map((b) => (b[i] as string).length)),
  );
  const line = (cells: string[]) =>
    cells
      .map((c, i) => c.padEnd(widths[i] as number))
      .join("  ")
      .trimEnd();
  return [line(head), line(widths.map((w) => "-".repeat(w))), ...body.map(line)].join("\n");
}
