/** The pieces of the home screen: the session table's columns, the activity list and the detail. */
import type { Session } from "@conveno/protocol";
import { Box, Text } from "ink";
import type { ReactNode } from "react";
import { startedByLabel } from "../../started-by.js";
import type { ActivityEntry, HelperAnswer } from "../contract.js";
import {
  type Cell,
  type Column,
  cellWidth,
  cutCells,
  padCells,
  type Tone,
  treePrefix,
  wrapRows,
} from "../kit/index.js";
import { tint, useKit } from "../kit/util.js";
import { sessionLabel, sessionTool, shortName } from "../names.js";
import { needLine, wakeStopText } from "../needs.js";
import { plain, ScrollView } from "../ui.js";
import { age, parentOf, type SessionRow } from "./layout.js";
import { clock, isGone, needsYou, stateGroup, stateText, stateWord, wasDenied } from "./util.js";

/** How long a row shows the arrow of a message it sent (→) or got (←). */
export const FLASH_MS = 1500;

export interface Flash {
  id: string;
  from: string;
  to?: string | undefined;
}

/** The state glyph and its colour. Words in the STATE column say the same. */
function stateIcon(s: Session, ascii: boolean): Cell {
  if (wasDenied(s)) return { text: ascii ? "x" : "✗", tone: "error" };
  if (needsYou(s)) return { text: ascii ? "@" : "◉", tone: "warn" };
  if (isGone(s)) return { text: ascii ? "." : "·", tone: "quiet" };
  if (s.status === "busy") return { text: ascii ? "*" : "●", tone: "ok" };
  if (s.status === "offline") return { text: ascii ? "." : "·", tone: "quiet" };
  return { text: ascii ? "o" : "○", tone: "quiet" };
}

function stateTone(s: Session): Tone | undefined {
  if (wasDenied(s)) return "error";
  if (needsYou(s)) return "warn";
  if (isGone(s)) return "quiet";
  if (s.status === "busy") return undefined;
  if (s.wakeStopped) return "warn";
  return "quiet";
}

const GROUP_ORDER = ["working", "needs you", "denied", "waking up"];
const groupRank = (group: string): number => {
  const i = GROUP_ORDER.indexOf(group);
  return i < 0 ? GROUP_ORDER.length : i;
};

/** "Codex api-fix". Its STATE says when it is away or closed. */
function sessionName(s: Session): string {
  return `${sessionTool(s)} ${shortName(s.name)}`;
}

/** How it started, as the STARTED column and the detail say it. */
const startedText = (s: Session, short = false): string => startedByLabel(s, short) ?? "";

/** The ways to say it, longest first, for a SESSION cell that may be short. */
const startedTails = (s: Session): string[] => {
  const full = startedText(s);
  return full ? [full, startedText(s, true), s.helper ? "helper" : ""] : [];
};

/**
 * The table's columns: the state glyph, SESSION (its name, and how it started in quiet words after
 * it), STATE, which takes all the room left, and AGE at the right edge. A narrow window loses
 * AGE first, and then the end of how a session started. The tree prefix gets two cells a level
 * under 80 columns.
 */
export function sessionColumns(opts: {
  ascii: boolean;
  compact: boolean;
  flash?: Flash | undefined;
  now?: number;
  /** The rows, so SESSION asks for no more width than its longest cell. */
  rows?: readonly SessionRow[];
}): Column<SessionRow>[] {
  const { ascii, compact, flash } = opts;
  const sessions = (opts.rows ?? []).flatMap((r) => (r.kind === "session" ? [r] : []));
  const longest = (f: (r: (typeof sessions)[number]) => string, fallback: number): number =>
    sessions.length ? Math.max(...sessions.map((r) => cellWidth(f(r)))) : fallback;
  const nameW = longest((r) => {
    const started = startedText(r.session);
    return `${treePrefix(r.lasts, { ascii, compact })}${sessionName(r.session)} ->${started ? `  ${started}` : ""}`;
  }, 32);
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
      ideal: Math.min(64, nameW),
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
        const tail = startedTails(s);
        const named = `${treePrefix(row.lasts, { ascii, compact })}${sessionName(s)}${arrow}`;
        const text = named;
        const more = tail.length > 0 ? { tail } : {};
        if (arrow) return { text, tone: "entry", bold: true, ...more };
        // A session that is away or closed is dimmed.
        return isGone(s) ? { text, tone: "quiet", ...more } : { text, ...more };
      },
    },
    {
      id: "state",
      head: "state",
      // Wide enough for "waiting for permission", the state that matters most.
      min: 23,
      ideal: 28,
      grow: true,
      cell: (row) => {
        const s = only(row);
        if (!s) return "";
        const tone = stateTone(s);
        const text = stateText(s, opts.now);
        return tone ? { text, tone } : text;
      },
    },
    {
      id: "age",
      head: "age",
      min: 4,
      ideal: 5,
      drop: 1,
      align: "right",
      cell: (row) => {
        const s = only(row);
        return { text: s ? age(s.startedAt, opts.now) : "", tone: "quiet" };
      },
    },
  ];
}

/** The activity list, newest last, following new lines until you scroll up. */
export function ActivityList({
  entries,
  width,
  height,
}: {
  entries: ActivityEntry[];
  width: number;
  height: number;
}) {
  const k = useKit();
  if (height <= 0) return null;
  if (entries.length === 0) {
    return (
      <Box flexDirection="column">
        {wrapRows("Messages between your tools show up here.", width)
          .slice(0, height)
          .map((row) => (
            <Text key={row} wrap="truncate" {...k.quiet}>
              {row}
            </Text>
          ))}
      </Box>
    );
  }
  const lines = entries.map((e) => (
    <Text key={e.id} wrap="truncate" {...k.quiet}>
      {cutCells(`${clock(e.at)}  ${plain(e.text, k.ascii)}`, width, k.ascii)}
    </Text>
  ));
  return <ScrollView lines={lines} height={height} stickToBottom />;
}

/**
 * One `label  value` field of the detail, as rows: the value wraps under itself and is never cut
 * (a folder path, a long model name, what a session is doing).
 */
function fieldRows(
  k: ReturnType<typeof useKit>,
  f: { key: string; label: string; value: string; width: number; tone?: Tone },
): ReactNode[] {
  const rows = wrapRows(plain(f.value, k.ascii), Math.max(1, f.width - LABEL_W));
  return rows.map((row, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: rows of one field, in order
    <Text key={`${f.key}${i}`} wrap="truncate">
      <Text {...k.quiet}>
        {i === 0 ? padCells(f.label, LABEL_W, { ascii: k.ascii }) : " ".repeat(LABEL_W)}
      </Text>
      <Text {...(f.tone ? tint(k.c[f.tone]) : k.ink)}>{row}</Text>
    </Text>
  ));
}

/** Cells for a field's label. */
const LABEL_W = 10;

function Rule({ title, width }: { title: string; width: number }) {
  const k = useKit();
  const h = k.ascii ? "-" : "─";
  // The line fills the width exactly, so it is never cut with dots.
  const head = cutCells(`${h} ${title} `, width, k.ascii);
  return (
    <Text wrap="truncate" {...k.quiet}>
      {head + h.repeat(Math.max(0, width - cellWidth(head)))}
    </Text>
  );
}

/**
 * What the detail panel shows about one session: its state, model, folder, who started it, the
 * question waiting on you, its last messages and its helpers, in `height` rows. The panel's title
 * names the session. A section is cut at the bottom, and left out when not one of its rows fits.
 */
export function DetailBody({
  session: s,
  all,
  activity,
  width,
  height,
  now,
  answer,
}: {
  session: Session;
  /** A helper's last answer, when it has given one. */
  answer?: HelperAnswer | undefined;
  all: readonly Session[];
  activity: readonly ActivityEntry[];
  width: number;
  height: number;
  /** The clock, for "away since". Default: the system's. */
  now?: number;
}) {
  const k = useKit();
  const icon = stateIcon(s, k.ascii);
  const workers = all.filter((o) => parentOf(o) === s.id);
  const counts = new Map<string, number>();
  for (const w of workers) counts.set(stateGroup(w), (counts.get(stateGroup(w)) ?? 0) + 1);
  const helperCounts = [...counts]
    .sort(([a], [b]) => groupRank(a) - groupRank(b))
    .map(([group, n]) => `${n} ${group}`)
    .join(", ");
  const label = sessionLabel(s, all);
  const mine = activity.filter((e) => e.text.includes(label)).slice(-4);
  const where = `${s.remote ? (s.deviceName ?? "another computer") : "this computer"} · ${s.cwd}`;
  const asking = needsYou(s) || wasDenied(s);
  // The wake line has its own section below; the field says the plain state.
  const { wakeStopped: _stopped, ...plainState } = s;
  // A session that hit its limit is not being woken, so it is idle with its messages waiting.
  const stopped = s.wakeStopped !== undefined && s.status !== "busy" && !asking && !isGone(s);
  const stateField = stopped
    ? `idle${(s.unreadCount ?? 0) > 0 ? ` · ${s.unreadCount} unread` : ""}`
    : asking
      ? stateWord(s)
      : stateText(plainState, now, true);

  const field = (key: string, value: string, tone?: Tone): ReactNode[] =>
    fieldRows(k, { key, label: key, value, width, ...(tone ? { tone } : {}) });
  const fields: ReactNode[] = [
    ...field("state", `${icon.text} ${stateField}`, icon.tone),
    ...(s.helper && s.model ? field("model", s.model) : []),
    ...field("where", where),
    ...(startedText(s) ? field("started", startedText(s)) : []),
    ...(workers.length > 0 ? field("helpers", `${workers.length} (${helperCounts})`) : []),
    ...((s.unreadCount ?? 0) > 0 ? field("unread", String(s.unreadCount)) : []),
  ];

  const sections: { title: string; tone?: "error" | "warn"; rows: ReactNode[] }[] = [];
  // `scope` keeps the keys of one text apart from the next one's in the same section.
  const lines = (text: string, tone: "error" | "warn", scope = ""): ReactNode[] =>
    wrapRows(plain(text, k.ascii), Math.max(1, width - 2)).map((line, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: wrapped lines of one text
      <Text key={`${scope}:${i}`} wrap="truncate" {...tint(k.c[tone])}>
        {`  ${line}`}
      </Text>
    ));
  const needs = s.needsYou ?? [];
  if (s.waitingForYou) {
    sections.push({
      title: "Waiting on you",
      tone: "warn",
      rows: lines(
        `It is waiting for you on ${s.deviceName ?? "that computer"}. Answer it there.`,
        "warn",
        "waiting",
      ),
    });
  } else if (needs.length > 0) {
    sections.push({
      title: "Waiting on you",
      tone: "warn",
      rows: [
        ...needs.flatMap((n, i) => lines(needLine(n), "warn", `need-${i}-${n.id}`)),
        ...(s.remote
          ? []
          : lines(
              needs.some((n) => n.answerable === "here")
                ? "Press y to answer."
                : "Answer it in its own window.",
              "warn",
              "hint",
            )),
      ],
    });
  } else if (asking && s.statusText) {
    const tone = wasDenied(s) ? "error" : "warn";
    sections.push({
      title: wasDenied(s) ? "Denied" : "Waiting on you",
      tone,
      rows: lines(s.statusText, tone),
    });
  }
  if (s.wakeStopped) {
    sections.push({
      title: "Not waking itself",
      tone: "warn",
      rows: lines(wakeStopText(s.wakeStopped.reason, s.deliveryTier), "warn"),
    });
  }
  if (answer && answer.text.trim() !== "") {
    sections.push({
      title: "Last answer",
      rows: wrapRows(plain(answer.text, k.ascii), Math.max(1, width - 2)).map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: wrapped lines of one text
        <Text key={`answer:${i}`} wrap="truncate" {...k.ink}>
          {`  ${line}`}
        </Text>
      )),
    });
  }
  if (mine.length > 0) {
    sections.push({
      title: "Last messages",
      rows: mine.map((e) => (
        <Text key={e.id} wrap="truncate" {...k.quiet}>
          {cutCells(`${clock(e.at)}  ${plain(e.text, k.ascii)}`, width, k.ascii)}
        </Text>
      )),
    });
  }
  if (workers.length > 0) {
    sections.push({
      title: "Helpers",
      rows: workers.map((w) => {
        const wi = stateIcon(w, k.ascii);
        return (
          <Text key={w.id} wrap="truncate">
            <Text {...(wi.tone ? tint(k.c[wi.tone]) : k.ink)}>{`${wi.text} `}</Text>
            <Text {...k.ink}>
              {padCells(cutCells(sessionName(w), 22, k.ascii), 23, { ascii: k.ascii })}
            </Text>
            <Text {...k.quiet}>
              {cutCells(plain(stateText(w, now), k.ascii), Math.max(0, width - 25), k.ascii)}
            </Text>
          </Text>
        );
      }),
    });
  }

  // Fields first, then each section (a blank row, its heading, its rows) while one row fits.
  let left = Math.max(0, height - fields.length);
  const shown: ReactNode[] = [];
  for (const sec of sections) {
    if (left < 3) break;
    const rows = sec.rows.slice(0, left - 2);
    left -= 2 + rows.length;
    shown.push(
      <Box key={sec.title} flexDirection="column" flexShrink={0}>
        <Text> </Text>
        <Rule title={sec.title} width={width} />
        {rows}
      </Box>,
    );
  }
  return (
    <Box flexDirection="column" width={width}>
      {fields.slice(0, height)}
      {shown}
    </Box>
  );
}
