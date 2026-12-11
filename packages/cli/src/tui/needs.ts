/** Plain words for what a session waits on you for, shared by the list, the detail and the answer dialog. */
import type { NeedOption, NeedsYou, Session } from "@conveno/protocol";

/** One line for a need: `Bash: npm test`, or just the text. */
export function needLine(n: Pick<NeedsYou, "text" | "tool">): string {
  const text = n.text.replace(/\s+/g, " ").trim();
  // "Bash: Run npm test" already names the tool, whatever the case.
  return n.tool && !text.toLowerCase().startsWith(n.tool.toLowerCase())
    ? `${n.tool}: ${text}`
    : text;
}

/** What the STATE column says for a session with open needs: the first one, and how many more. */
export function needsText(needs: readonly NeedsYou[]): string {
  const [first] = needs;
  if (!first) return "";
  const more = needs.length > 1 ? ` (+${needs.length - 1} more)` : "";
  return `needs you${more} · ${needLine(first)}`;
}

/** Why Conveno stopped waking a session, and what to do. */
export function wakeStopText(
  reason: NonNullable<Session["wakeStopped"]>["reason"],
  tier?: Session["deliveryTier"],
): string {
  // A background helper has no window: a message from the person is how it goes on.
  const go = tier === "acp" ? "Send it a message to go on." : "Type in its window to go on.";
  return reason === "hourly" ? `Hit the hourly limit. ${go}` : `Stopped waking itself. ${go}`;
}

/** Allow choices first, deny last, the rest between, each group in the order given. */
export function sortedOptions(options: readonly NeedOption[] = []): NeedOption[] {
  const rank = (o: NeedOption): number =>
    o.effect === "allow_once" || o.effect === "allow_always" ? 0 : o.effect === "deny" ? 2 : 1;
  return options
    .map((o, i) => ({ o, i }))
    .sort((a, b) => rank(a.o) - rank(b.o) || a.i - b.i)
    .map((x) => x.o);
}

/** The reason `needs.answer` failed, in plain words. */
export function answerErrorText(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === -32002) return "It was already answered or timed out.";
  if (code === -32006) return "Answer this in its own window.";
  if (code === -32602) return "That answer was not accepted. Try another one.";
  const line = (e instanceof Error ? e.message : "").split("\n")[0]?.trim();
  return line || "That did not send. Try again.";
}
