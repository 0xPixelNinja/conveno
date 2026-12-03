import { type UiTheme, useTheme } from "../ui.js";

/** `{ color }` when the theme has that colour, else nothing. Colours come only from the theme. */
export const tint = (c: string | undefined): { color?: string } => (c ? { color: c } : {});

/** Bold only where the theme has colour (NO_COLOR means no colour and no bold) and allows it. */
export const strong = (t: UiTheme): { bold?: boolean } =>
  t.colour && t.bold !== false ? { bold: true } : {};

/** The theme plus ready-made `quiet` and `ink` colour props, for one-line use in components. */
export function useKit(): UiTheme & { quiet: { color?: string }; ink: { color?: string } } {
  const t = useTheme();
  return { ...t, quiet: tint(t.c.quiet), ink: tint(t.c.ink) };
}
