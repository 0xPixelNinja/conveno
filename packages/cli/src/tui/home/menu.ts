/** The menu (ctrl+p or /) and the key list (?): both open as a `DialogSelect` over home. */
import type { ChoiceItem } from "../kit/index.js";

export interface MenuItem {
  id: string;
  label: string;
  /** The key that does the same from home. */
  hint?: string;
}

export const MENU_ITEMS: MenuItem[] = [
  { id: "send", label: "Send a message", hint: "enter" },
  { id: "peek", label: "Show details", hint: "space" },
  { id: "activity", label: "Show all the activity", hint: "a" },
  { id: "lead", label: "Put someone in charge", hint: "l" },
  { id: "rename", label: "Rename", hint: "r" },
  { id: "start", label: "Start a helper", hint: "n" },
  { id: "stop", label: "Stop this helper", hint: "s" },
  { id: "remove", label: "Remove this session", hint: "x" },
  { id: "setup", label: "Set up tools" },
  { id: "check", label: "Check setup", hint: "c" },
  { id: "workers", label: "Worker access" },
  { id: "downloads", label: "Helper downloads" },
  { id: "models", label: "Worker models" },
  { id: "computers", label: "Other computers" },
  { id: "account", label: "Account" },
  { id: "update", label: "Update Conveno", hint: "u" },
  { id: "uninstall", label: "Uninstall Conveno" },
  { id: "quit", label: "Quit", hint: "q" },
];

/** The key list. Picking a row does what the key does. */
export const KEY_ITEMS: ChoiceItem[] = [
  { id: "move", label: "↑ ↓", hint: "move between your sessions (or click one)" },
  { id: "send", label: "enter or m", hint: "send a message to the one you picked" },
  { id: "peek", label: "space", hint: "show its details" },
  { id: "activity", label: "a", hint: "all the activity between your sessions" },
  { id: "lead", label: "l", hint: "put it in charge" },
  { id: "rename", label: "r", hint: "rename it" },
  { id: "start", label: "n", hint: "start a new helper" },
  { id: "stop", label: "s", hint: "stop a helper you started" },
  { id: "remove", label: "x", hint: "take it off the list" },
  { id: "check", label: "c", hint: "check your setup" },
  { id: "fix", label: "f", hint: "fix a tool that needs it" },
  { id: "update", label: "u", hint: "update Conveno" },
  { id: "menu", label: "ctrl+p or /", hint: "the menu" },
  { id: "keys", label: "?", hint: "this list" },
  { id: "quit", label: "q", hint: "quit (your tools keep running)" },
];
