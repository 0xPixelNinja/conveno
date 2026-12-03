/** The pieces of the home screen: the session table's columns, the activity list and the detail. */
import type { Session } from "@conveno/protocol";
import { Box, Text } from "ink";
import type { ActivityEntry } from "../contract.js";
import {
  type Cell,
  COL_GAP,
  type Column,
  cellWidth,
  cutCells,
  MARKER_W,
  padCells,
  type Tone,
  treePrefix,
} from "../kit/index.js";
import { strong, tint, useKit } from "../kit/util.js";
import { sessionLabel, sessionTool, shortName } from "../names.js";
import { ScrollView } from "../ui.js";
import { age, type SessionRow } from "./layout.js";
import { clock, needsYou, stateText, stateWord, wasDenied } from "./util.js";

/** How long a row shows the arrow of a message it sent (→) or got (←). */
export const FLASH_MS = 1500;

export interface Flash {
  id: string;
  from: string;
  to?: string | undefined;
}

/** The state glyph and its colour. Words in the STATE column say the same. */
export function stateIcon(s: Session, ascii: boolean): Cell {
  if (wasDenied(s)) return { text: ascii ? "x" : "✗", tone: "error" };
  if (needsYou(s)) return { text: ascii ? "@" : "◉", tone: "warn" };
  if (s.status === "busy") return { text: ascii ? "*" : "●", tone: "ok" };
  if (s.status === "offline") return { text: ascii ? "." : "·", tone: "quiet" };
  return { text: ascii ? "o" : "○", tone: "quiet" };
}

function stateTone(s: Session): Tone | undefined {
  if (wasDenied(s)) return "error";
  if (needsYou(s)) return "warn";
  if (s.status === "busy") return undefined;
  return "quiet";
}

/** "Codex api-fix", plus "lead" for the lead. */
export function sessionName(s: Session): string {
  return `${sessionTool(s)} ${shortName(s.name)}${s.isOrchestrator ? "  lead" : ""}`;
}

/**
 * The table's columns. Narrow windows lose AGE first, then MODEL (`drop`); the tree prefix gets
 * two cells a level under 80 columns.
 */
export function sessionColumns(opts: {
  ascii: boolean;
  compact: boolean;
  flash?: Flash | undefined;
  now?: number;
  /** The rows, so SESSION and MODEL ask for no more width than their longest cell. */
  rows?: readonly SessionRow[];
}): Column<SessionRow>[] {
  const { ascii, compact, flash } = opts;
  const sessions = (opts.rows ?? []).flatMap((r) => (r.kind === "session" ? [r] : []));
  const longest = (f: (r: (typeof sessions)[number]) => string, fallback: number): number =>
    sessions.length ? Math.max(...sessions.map((r) => cellWidth(f(r)))) : fallback;
  const nameW = longest(
    (r) => `${treePrefix(r.lasts, { ascii, compact })}${sessionName(r.session)} ->`,
    32,
  );
  const modelW = longest((r) => r.session.model ?? "", 16);
  const only = (row: SessionRow): Session | undefined =>
    row.kind === "session" ? row.session : undefined;
  return [
    {
      id: "icon",
      min: 1,
      ideal: 1,
      cell: (row) => {
        const s = only(row);
        return s ? stateIcon(s, ascii) : "";
      },
    },
    {
      id: "session",
      head: "session",
      min: 20,
      ideal: Math.min(40, nameW),
      cell: (row) => {
        if (row.kind !== "session") return "";
        const s = row.session;
        const arrow =
          flash?.from === s.id
            ? ascii
              ? " ->"
              : " →"
            : flash?.to === s.id
              ? ascii
                ? " <-"
                : " ←"
              : "";
        const text = `${treePrefix(row.lasts, { ascii, compact })}${sessionName(s)}${arrow}`;
        if (arrow) return { text, tone: "entry", bold: true };
        return s.isOrchestrator ? { text, bold: true } : text;
      },
    },
    {
      id: "state",
      head: "state",
      min: 16,
      ideal: 28,
      grow: true,
      cell: (row) => {
        const s = only(row);
        if (!s) return "";
        const tone = stateTone(s);
        return tone ? { text: stateText(s), tone } : stateText(s);
      },
    },
    {
      id: "model",
      head: "model",
      min: Math.min(14, Math.max(8, modelW)),
      ideal: Math.min(24, Math.max(10, modelW)),
      eager: true,
      drop: 2,
      cell: (row) => ({ text: only(row)?.model ?? "", tone: "quiet" }),
    },
    {
      id: "age",
      head: "age",
      min: 4,
      ideal: 5,
      drop: 3,
      cell: (row) => {
        const s = only(row);
        return { text: s ? age(s.startedAt, opts.now) : "", tone: "quiet" };
      },
    },
  ];
}

/**
 * The quiet second line of a session's row, under its name: the tree line goes on (`│`) where
 * the tree does, then `text` (from `lastLine`), cut to the row.
 */
export function SecondLine({
  row,
  text,
  width,
  compact,
}: {
  row: Extract<SessionRow, { kind: "session" }>;
  text: string;
  width: number;
  compact: boolean;
}) {
  const k = useKit();
  const pipe = k.ascii ? "|" : "│";
  const pad = compact ? 1 : 2;
  // The marker, the one-cell icon column and the gap after it.
  const lead = " ".repeat(MARKER_W + 1 + COL_GAP);
  const tree = row.lasts
    .map((last) => (last ? " ".repeat(pad + 1) : `${pipe}${" ".repeat(pad)}`))
    .join("");
  const own = row.kids ? `${pipe} ` : "  ";
  const prefix = `${lead}${tree}${own}`;
  return (
    <Text wrap="truncate" {...k.quiet}>
      {cutCells(`${prefix}${text}`, width, k.ascii)}
    </Text>
  );
}

/** The activity list, newest last, following new lines until you scroll up. */
export function ActivityList({
  entries,
  width,
  height,
  isActive,
}: {
  entries: ActivityEntry[];
  width: number;
  height: number;
  isActive: boolean;
}) {
  const k = useKit();
  if (height <= 0) return null;
  if (entries.length === 0) {
    return (
      <Text wrap="truncate" {...k.quiet}>
        {cutCells("Messages between your tools show up here.", width, k.ascii)}
      </Text>
    );
  }
  const lines = entries.map((e) => (
    <Text key={e.id} wrap="truncate" {...k.quiet}>
      {cutCells(`${clock(e.at)}  ${e.text}`, width, k.ascii)}
    </Text>
  ));
  return <ScrollView lines={lines} height={height} stickToBottom isActive={isActive} />;
}

/** One `label  value` line of the detail. */
function Field({
  label,
  value,
  width,
  tone,
}: {
  label: string;
  value: string;
  width: number;
  tone?: Tone;
}) {
  const k = useKit();
  return (
    <Text wrap="truncate">
      <Text {...k.quiet}>{padCells(label, 10, { ascii: k.ascii })}</Text>
      <Text {...(tone ? tint(k.c[tone]) : k.ink)}>
        {cutCells(value, Math.max(1, width - 10), k.ascii)}
      </Text>
    </Text>
  );
}

function Rule({ title, width }: { title: string; width: number }) {
  const k = useKit();
  const h = k.ascii ? "-" : "─";
  return (
    <Text wrap="truncate" {...k.quiet}>
      {cutCells(`${h} ${title} ${h.repeat(Math.max(0, width))}`, width, k.ascii)}
    </Text>
  );
}

/**
 * What the detail panel shows about one session: its state, model, folder, who started it, the
 * question waiting on you, its last messages and its workers. The panel clips what does not fit.
 */
export function DetailBody({
  session: s,
  all,
  activity,
  width,
}: {
  session: Session;
  all: readonly Session[];
  activity: readonly ActivityEntry[];
  width: number;
}) {
  const k = useKit();
  const icon = stateIcon(s, k.ascii);
  const spawner = s.spawnedBy ? all.find((o) => o.id === s.spawnedBy) : undefined;
  const workers = all.filter((o) => o.spawnedBy === s.id);
  const busy = workers.filter((w) => w.status === "busy").length;
  const label = sessionLabel(s, all);
  const mine = activity.filter((e) => e.text.includes(label)).slice(-4);
  const where = `${s.remote ? (s.deviceName ?? "another computer") : "this computer"} · ${s.cwd}`;
  const asking = needsYou(s) || wasDenied(s);
  return (
    <Box flexDirection="column" width={width}>
      <Text wrap="truncate">
        <Text {...strong(k)} {...k.ink}>
          {cutCells(sessionTool(s), width, k.ascii)}
        </Text>
        <Text {...k.ink}>
          {cutCells(`  ${shortName(s.name)}`, Math.max(0, width - sessionTool(s).length), k.ascii)}
        </Text>
        {s.isOrchestrator ? (
          <Text {...tint(k.c.entry)}>{k.ascii ? "  * lead" : "  ◆ lead"}</Text>
        ) : null}
      </Text>
      <Text> </Text>
      <Field
        label="state"
        value={`${icon.text} ${asking ? stateWord(s) : stateText(s)}`}
        width={width}
        {...(icon.tone ? { tone: icon.tone } : {})}
      />
      {s.model ? <Field label="model" value={s.model} width={width} /> : null}
      <Field label="where" value={where} width={width} />
      {spawner ? (
        <Field label="spawned" value={`by ${sessionLabel(spawner, all)}`} width={width} />
      ) : null}
      {workers.length > 0 ? (
        <Field
          label="workers"
          value={`${workers.length} (${busy} working, ${workers.length - busy} idle)`}
          width={width}
        />
      ) : null}
      {(s.unreadCount ?? 0) > 0 ? (
        <Field label="unread" value={String(s.unreadCount)} width={width} />
      ) : null}
      {asking && s.statusText ? (
        <>
          <Text> </Text>
          <Rule title={wasDenied(s) ? "Denied" : "Waiting on you"} width={width} />
          <Text wrap="wrap" {...tint(k.c[wasDenied(s) ? "error" : "warn"])}>
            {`  ${s.statusText}`}
          </Text>
        </>
      ) : null}
      {mine.length > 0 ? (
        <>
          <Text> </Text>
          <Rule title="Last messages" width={width} />
          {mine.map((e) => (
            <Text key={e.id} wrap="truncate" {...k.quiet}>
              {cutCells(`${clock(e.at)}  ${e.text}`, width, k.ascii)}
            </Text>
          ))}
        </>
      ) : null}
      {workers.length > 0 ? (
        <>
          <Text> </Text>
          <Rule title="Workers" width={width} />
          {workers.map((w) => {
            const wi = stateIcon(w, k.ascii);
            return (
              <Text key={w.id} wrap="truncate">
                <Text {...(wi.tone ? tint(k.c[wi.tone]) : k.ink)}>{`${wi.text} `}</Text>
                <Text {...k.ink}>
                  {padCells(cutCells(sessionName(w), 22, k.ascii), 23, { ascii: k.ascii })}
                </Text>
                <Text {...k.quiet}>{cutCells(stateText(w), Math.max(0, width - 25), k.ascii)}</Text>
              </Text>
            );
          })}
        </>
      ) : null}
    </Box>
  );
}
