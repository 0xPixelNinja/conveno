/**
 * Turns a frame the app drew (text with colour codes) into SVG, one terminal cell per character.
 * Shared by readme-shot.tsx (the still home screen) and readme-demo.tsx (the animated demo).
 *
 * Ink only writes colour codes when it thinks the terminal has colour, so the scripts run with
 * FORCE_COLOR=3. `assertColour` stops them when a frame has none, which would give a grey image.
 */

export const INK = "#E4EAF1";
export const GROUND = "#0B121C";

export interface Cell {
  ch: string;
  fg: string;
  bg?: string;
  bold: boolean;
}

const hex = (r: number, g: number, b: number): string =>
  `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`.toUpperCase();

export function assertColour(frame: string): void {
  if (!frame.includes("\x1b[38;2;")) {
    console.error("The frame has no colour. Run the script with FORCE_COLOR=3.");
    process.exit(1);
  }
}

export function parse(text: string): Cell[][] {
  const out: Cell[][] = [];
  for (const line of text.split("\n")) {
    const row: Cell[] = [];
    let fg = INK;
    let bg: string | undefined;
    let bold = false;
    // biome-ignore lint/suspicious/noControlCharactersInRegex: reads colour codes.
    const re = /\x1b\[([0-9;]*)m|([^\x1b])/gu;
    for (const m of line.matchAll(re)) {
      if (m[2] !== undefined) {
        row.push({ ch: m[2], fg, ...(bg ? { bg } : {}), bold });
        continue;
      }
      const p = (m[1] || "0").split(";").map(Number);
      for (let i = 0; i < p.length; i++) {
        const n = p[i];
        if (n === 0) {
          fg = INK;
          bg = undefined;
          bold = false;
        } else if (n === 1) bold = true;
        else if (n === 22) bold = false;
        else if (n === 39) fg = INK;
        else if (n === 49) bg = undefined;
        else if ((n === 38 || n === 48) && p[i + 1] === 2) {
          const c = hex(p[i + 2] ?? 0, p[i + 3] ?? 0, p[i + 4] ?? 0);
          if (n === 38) fg = c;
          else bg = c;
          i += 4;
        }
      }
    }
    out.push(row);
  }
  while (out.length > 0 && out[out.length - 1]?.length === 0) out.pop();
  return out;
}

export const FS = 14;
export const CW = 8.4;
export const LH = 19;
export const PAD_X = 20;
export const PAD_TOP = 18;
export const PAD_BOTTOM = 14;
const BOX = "─│╭╮╰╯├└┬┴┼┤┌┐┘";

export const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n = (v: number): string => String(Math.round(v * 100) / 100);

/** One box-drawing character as path segments in its cell. Rounded corners get an arc. */
function boxPath(ch: string, x: number, y: number): string {
  const cx = x + CW / 2;
  const cy = y + LH / 2;
  const r = Math.min(CW, LH) / 2;
  const L = `M${n(x)} ${n(cy)}H${n(cx)}`;
  const R = `M${n(cx)} ${n(cy)}H${n(x + CW)}`;
  const U = `M${n(cx)} ${n(y)}V${n(cy)}`;
  const D = `M${n(cx)} ${n(cy)}V${n(y + LH)}`;
  switch (ch) {
    case "─":
      return `M${n(x)} ${n(cy)}H${n(x + CW)}`;
    case "│":
      return `M${n(cx)} ${n(y)}V${n(y + LH)}`;
    case "╭":
      return `M${n(x + CW)} ${n(cy)}H${n(cx + r)}A${n(r)} ${n(r)} 0 0 0 ${n(cx)} ${n(cy + r)}V${n(y + LH)}`;
    case "╮":
      return `M${n(x)} ${n(cy)}H${n(cx - r)}A${n(r)} ${n(r)} 0 0 1 ${n(cx)} ${n(cy + r)}V${n(y + LH)}`;
    case "╰":
      return `M${n(cx)} ${n(y)}V${n(cy - r)}A${n(r)} ${n(r)} 0 0 0 ${n(cx + r)} ${n(cy)}H${n(x + CW)}`;
    case "╯":
      return `M${n(cx)} ${n(y)}V${n(cy - r)}A${n(r)} ${n(r)} 0 0 1 ${n(cx - r)} ${n(cy)}H${n(x)}`;
    case "├":
      return `M${n(cx)} ${n(y)}V${n(y + LH)}${R}`;
    case "┤":
      return `M${n(cx)} ${n(y)}V${n(y + LH)}${L}`;
    case "└":
      return `${U}${R}`;
    case "┘":
      return `${U}${L}`;
    case "┌":
      return `${D}${R}`;
    case "┐":
      return `${D}${L}`;
    case "┬":
      return `M${n(x)} ${n(cy)}H${n(x + CW)}${D}`;
    case "┴":
      return `M${n(x)} ${n(cy)}H${n(x + CW)}${U}`;
    default:
      return `M${n(x)} ${n(cy)}H${n(x + CW)}M${n(cx)} ${n(y)}V${n(y + LH)}`;
  }
}

/** One row of cells as SVG: backgrounds, then lines, then text. `y` is the row number. */
export function rowSvg(row: Cell[], y: number): string {
  const top = PAD_TOP + y * LH;
  const base = top + LH / 2 + FS * 0.36;
  const parts: string[] = [];
  const paths = new Map<string, string[]>();
  for (let x = 0; x < row.length; ) {
    const bg = row[x]?.bg;
    let e = x + 1;
    while (e < row.length && row[e]?.bg === bg) e++;
    if (bg) {
      parts.push(
        `<rect x="${n(PAD_X + x * CW)}" y="${n(top)}" width="${n((e - x) * CW)}" height="${LH}" fill="${bg}" shape-rendering="crispEdges"/>`,
      );
    }
    x = e;
  }
  const text: string[] = [];
  // Plain ASCII in runs, anything else one cell at a time, centred.
  for (let x = 0; x < row.length; ) {
    const c = row[x] as Cell;
    if (c.ch === " ") {
      x++;
      continue;
    }
    if (BOX.includes(c.ch)) {
      const list = paths.get(c.fg) ?? [];
      list.push(boxPath(c.ch, PAD_X + x * CW, top));
      paths.set(c.fg, list);
      x++;
      continue;
    }
    const weight = c.bold ? ' font-weight="700"' : "";
    if (c.ch.charCodeAt(0) > 126) {
      text.push(
        `<text x="${n(PAD_X + x * CW + CW / 2)}" y="${n(base)}" fill="${c.fg}" text-anchor="middle"${weight}>${esc(c.ch)}</text>`,
      );
      x++;
      continue;
    }
    let e = x + 1;
    let s = c.ch;
    while (e < row.length) {
      const d = row[e] as Cell;
      if (d.fg !== c.fg || d.bold !== c.bold || d.ch.charCodeAt(0) > 126 || BOX.includes(d.ch))
        break;
      // Stop at a gap of two spaces, so columns start where the app put them.
      if (d.ch === " " && row[e + 1]?.ch === " ") break;
      s += d.ch;
      e++;
    }
    s = s.trimEnd();
    text.push(
      `<text x="${n(PAD_X + x * CW)}" y="${n(base)}" fill="${c.fg}" textLength="${n(s.length * CW)}"${weight}>${esc(s)}</text>`,
    );
    x = e;
  }
  for (const [colour, list] of paths) {
    parts.push(
      `<path d="${list.join("")}" stroke="${colour}" stroke-width="1.2" fill="none" stroke-linecap="square"/>`,
    );
  }
  return parts.concat(text).join("");
}

/** The size of the terminal window around `cols` by `rows` cells. */
export function windowSize(cols: number, rows: number): { w: number; h: number } {
  return { w: PAD_X * 2 + cols * CW, h: PAD_TOP + PAD_BOTTOM + rows * LH };
}

/**
 * The SVG document: a dark terminal window on either page theme (only its border follows the
 * page), with `body` inside. `style` is CSS for the animation, if any.
 */
export function document(opts: {
  page: "light" | "dark";
  cols: number;
  rows: number;
  alt: string;
  body: string;
  style?: string;
}): string {
  const t = windowSize(opts.cols, opts.rows);
  const m = 1;
  const W = t.w + m * 2;
  const H = t.h + m * 2;
  const border = opts.page === "dark" ? "#2A384A" : "#C9D1DB";
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(W)} ${n(H)}" width="${n(W)}" height="${n(H)}" role="img" aria-label="${esc(opts.alt)}">`,
    `<title>${esc(opts.alt)}</title>`,
    opts.style ? `<style>${opts.style}</style>` : "",
    `<rect x="${m}" y="${m}" width="${n(t.w)}" height="${n(t.h)}" rx="10" fill="${GROUND}" stroke="${border}" stroke-width="1"/>`,
    `<g transform="translate(${m} ${m})" font-family="ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', 'DejaVu Sans Mono', monospace" font-size="${FS}" xml:space="preserve">`,
    opts.body,
    "</g></svg>",
    "",
  ]
    .filter((l) => l !== "")
    .concat("")
    .join("\n");
}
