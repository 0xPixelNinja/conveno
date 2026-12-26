/** The menu (ctrl+p or /) and the key list (?): both open as a `DialogSelect` over home. */
import type { ChoiceItem } from "../kit/index.js";

/** What the menu needs to know to leave out what does not apply. */
export interface MenuContext {
  /** A session is selected. Empty home has none, and "This session" goes. */
  session?: {
    /** On another computer: it cannot be stopped from here. */
    remote: boolean;
    /** It is a helper in the background: it can be stopped. */
    helper: boolean;
    /** It has something waiting on you, so "Answer" shows. */
    needs: boolean;
  };
  /** The detail is docked on the right, so "Show details" has nothing to open. */
  docked: boolean;
}

const item = (
  group: string,
  id: string,
  label: string,
  hint?: string,
  keywords?: string,
): ChoiceItem => ({
  id,
  label,
  group,
  ...(hint ? { hint } : {}),
  ...(keywords ? { keywords } : {}),
});

/**
 * The menu (ctrl+p or /), in groups. A group's heading is drawn left of its first row and is
 * never selectable. Keys on rows are the same keys home has.
 */
export function menuItems(ctx: MenuContext): ChoiceItem[] {
  const s = ctx.session;
  const here = "This session";
  return [
    ...(s
      ? [
          ...(s.needs ? [item(here, "answer", "Answer what it asks", "y")] : []),
          item(here, "send", "Send a message", s.helper && !s.remote ? "m" : "enter"),
          ...(ctx.docked ? [] : [item(here, "peek", "Show details", "space")]),
          item(here, "rename", "Rename", "r"),
          // Stop is for helpers on this computer. Remove works for any session here.
          ...(s.remote || !s.helper ? [] : [item(here, "stop", "Stop this helper", "s")]),
          item(here, "remove", "Remove this session", "x"),
        ]
      : []),
    item("Team", "start", "Start a helper", "n"),
    item("Team", "activity", "Show all the activity", "a"),
    item("Settings", "check", "Your tools", "c"),
    item("Settings", "helpers", "Helper settings"),
    item("Settings", "limits", "Limits"),
    item("Settings", "account", "Account"),
    item("Settings", "computers", "Other computers"),
    item("Conveno", "restart", "Restart Conveno", undefined, "daemon background service"),
    item(
      "Conveno",
      "service",
      "Stop or start Conveno",
      undefined,
      "background service daemon restart version",
    ),
    item("Conveno", "update", "Update Conveno", "u", "version"),
    item("Conveno", "uninstall", "Uninstall Conveno"),
    item("Conveno", "quit", "Quit (Conveno keeps running)", "q"),
  ];
}

/** Helper settings: the three screens that used to sit in the menu. */
export const HELPER_SETTINGS: ChoiceItem[] = [
  { id: "workers", label: "Helper access" },
  { id: "models", label: "Helper models" },
  { id: "downloads", label: "Helper downloads" },
];

/** The key list. Picking a row does what the key does. */
export const KEY_ITEMS: ChoiceItem[] = [
  { id: "move", label: "↑ ↓", hint: "move between your sessions (or click one)" },
  { id: "send", label: "m", hint: "send a message to the one you picked" },
  { id: "enter", label: "enter", hint: "helper: its last answer. Others: a message" },
  { id: "peek", label: "space", hint: "show its details" },
  { id: "activity", label: "a", hint: "all the activity between your sessions" },
  { id: "rename", label: "r", hint: "rename it" },
  { id: "start", label: "n", hint: "start a new helper" },
  { id: "stop", label: "s", hint: "stop a helper" },
  { id: "remove", label: "x", hint: "take it off the list" },
  { id: "answer", label: "y", hint: "answer what it asks" },
  { id: "check", label: "c", hint: "check your tools" },
  { id: "fix", label: "f", hint: "fix a tool that needs it" },
  { id: "update", label: "u", hint: "update Conveno" },
  { id: "menu", label: "ctrl+p or /", hint: "the menu" },
  { id: "keys", label: "?", hint: "this list" },
  { id: "quit", label: "q", hint: "quit (Conveno keeps running)" },
];
