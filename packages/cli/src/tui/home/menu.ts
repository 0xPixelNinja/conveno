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
  { id: "remove", label: "Remove this session", hint: "x" },
  { id: "setup", label: "Set up tools" },
  { id: "workers", label: "Worker access" },
  { id: "models", label: "Worker models" },
  { id: "computers", label: "Other computers" },
  { id: "account", label: "Account" },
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
  { id: "remove", label: "x", hint: "take it off the list" },
  { id: "fix", label: "f", hint: "fix a tool that needs it" },
  { id: "menu", label: "ctrl+p or /", hint: "the menu" },
  { id: "keys", label: "?", hint: "this list" },
  { id: "quit", label: "q", hint: "quit (your tools keep running)" },
];
