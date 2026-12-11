/**
 * Longest message text handed to `codex queue`, in UTF-16 units. A Windows command line holds
 * 32,767 characters, node and script paths included; Linux caps one argument at 128 KiB. Longer
 * text is cut, with a pointer to the inbox tool, which still has the whole messages.
 */
export const MAX_QUEUE_TEXT = 24_000;
const CUT_NOTE =
  "\n\n[Cut to fit a command line. Read the full messages with the conveno inbox tool.]";

/** `text`, cut to `MAX_QUEUE_TEXT` with a note when longer. */
export function fitQueueText(text: string): string {
  if (text.length <= MAX_QUEUE_TEXT) return text;
  let head = text.slice(0, MAX_QUEUE_TEXT - CUT_NOTE.length);
  // Do not leave half of a surrogate pair at the cut.
  if (/[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1);
  return head + CUT_NOTE;
}
