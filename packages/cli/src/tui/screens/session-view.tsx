/** One session, opened from the Sessions screen: Chat, Live view and Info. */

import { type DeliveryTier, type Message, OWNER_SESSION_ID, type Session } from "@conveno/protocol";
import { Box, Text, useInput } from "ink";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppActions, AppState, Layout, PeekResult } from "../contract.js";
import {
  type Colours,
  chipText,
  Ell,
  Label,
  Pane,
  paneInner,
  plain,
  Rule,
  relCompact,
  relTime,
  ScrollView,
  type ScrollViewHandle,
  shortPath,
  splitWidths,
  TextBox,
  useMouseEnabled,
  useTheme,
} from "../ui.js";
import { Hit } from "./kit.js";

/* ---------- helpers other screens share ---------- */

/** `10:41` in local time. */
export function clockTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** "41m ago", "just now". */
export function agoText(iso: string): string {
  const r = relTime(iso);
  if (r === "") return "";
  if (r === "now") return "just now";
  return r.endsWith("ago") ? r : `${r} ago`;
}

/** The plain text of a message, whatever its kind. */
export function messageText(m: Message): string {
  switch (m.kind) {
    case "text":
      return m.body.text;
    case "question":
      return m.body.question;
    case "answer":
      return m.body.response;
    case "handoff":
      return `Handoff: ${m.body.goal}`;
    case "system":
      return m.body.detail ? `${m.body.event}: ${m.body.detail}` : m.body.event;
  }
}

export const isFromOwner = (m: Message): boolean => m.from === OWNER_SESSION_ID;

/** Break text into lines of at most `width` characters. Keeps blank lines. */
export function wrapLines(text: string, width: number): string[] {
  const w = Math.max(4, width);
  const out: string[] = [];
  for (const para of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (para === "") {
      out.push("");
      continue;
    }
    let line = "";
    for (const word of para.split(/ +/)) {
      let rest = word;
      while ([...rest].length > w) {
        if (line) {
          out.push(line);
          line = "";
        }
        const chars = [...rest];
        out.push(chars.slice(0, w).join(""));
        rest = chars.slice(w).join("");
      }
      if (line === "") line = rest;
      else if ([...line].length + 1 + [...rest].length <= w) line += ` ${rest}`;
      else {
        out.push(line);
        line = rest;
      }
    }
    out.push(line);
  }
  return out;
}

export function wakesUp(tier: DeliveryTier): string {
  switch (tier) {
    case "live":
    case "acp":
      return "any time it gets a message";
    case "next_turn":
      return "when it finishes a step";
    case "inbox":
      return "on its next prompt";
  }
}

const quiet = (c: { quiet?: string | undefined }) =>
  c.quiet ? { color: c.quiet } : { dimColor: true };

/* ---------- tabs ---------- */

type Tab = "chat" | "live" | "info";
const TABS: { id: Tab; title: string }[] = [
  { id: "chat", title: "Chat" },
  { id: "live", title: "Live view" },
  { id: "info", title: "Info" },
];

const PANEL_WIDTH = 44;

export interface SessionViewProps {
  session: Session;
  state: AppState;
  actions: AppActions;
  layout: Layout;
  rows: number;
  columns: number;
  active: boolean;
  /** Start with the cursor in the message box. */
  focusBox: boolean;
  setTyping(typing: boolean): void;
  toast(text: string, level?: "ok" | "warn" | "error"): void;
  onClose(): void;
}

export function SessionView(props: SessionViewProps) {
  const { session, state, actions, layout, rows, columns, active, setTyping, toast, onClose } =
    props;
  const { c, ascii } = useTheme();
  const wide = layout === "wide";
  const [tab, setTab] = useState<Tab>("chat");
  const [boxFocus, setBoxFocus] = useState(props.focusBox);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState("");
  const sending = useRef(false);

  const typing = active && tab === "chat" && boxFocus;
  useEffect(() => {
    setTyping(typing);
    return () => setTyping(false);
  }, [typing, setTyping]);

  useEffect(() => {
    void actions.loadHistory(session.id).catch(() => undefined);
  }, [actions, session.id]);

  useInput(
    (input, key) => {
      if (key.escape) {
        if (draft !== "") setDraft("");
        else onClose();
        return;
      }
      if (key.tab && !wide) {
        const i = TABS.findIndex((t) => t.id === tab);
        const next = TABS[(i + (key.shift ? TABS.length - 1 : 1)) % TABS.length];
        if (next) setTab(next.id);
        return;
      }
      if (!boxFocus && tab === "chat" && (key.return || input === "i")) setBoxFocus(true);
    },
    { isActive: active },
  );

  const send = (text: string) => {
    const t = text.trim();
    if (t === "" || sending.current) return;
    sending.current = true;
    actions
      .send(session.name, t)
      .then(() => {
        setDraft("");
        setNote(session.status === "busy" ? "It gets this when it finishes its current step." : "");
        toast(`Sent to ${session.name}`);
      })
      .catch(() => toast("Couldn't send that. Try again.", "error"))
      .finally(() => {
        sending.current = false;
      });
  };

  const where = session.remote ? (session.deviceName ?? "another machine") : "this PC";
  const starter = session.spawnedBy
    ? (state.sessions.find((s) => s.id === session.spawnedBy)?.name ?? "another session")
    : "you";
  const status = statusWord(session);
  const sep = ascii ? " - " : " › ";
  const right = `auto ${session.auto ? "on" : "off"}  ${status.text}`;
  const left = plain(
    `Sessions${sep}${session.name} ${chipText(session.cli)} · ${shortPath(session.cwd, 40, ascii)} · ${where} · started by ${starter}`,
    ascii,
  );

  const split = splitWidths(columns, wide, { panelW: PANEL_WIDTH });
  // The header spans the chat and the panel, and stops where they stop on a very wide terminal.
  const frameW = wide ? split.mainW + split.panelW : Math.min(columns, 130);
  const headWidth = Math.max(10, frameW - right.length - 2);
  const panelW = split.panelW;
  // The chat keeps a gap before the panel's rule.
  const mainW = wide ? split.mainW - 2 : Math.min(columns, 130);

  const boxLines = Math.max(1, Math.min(4, draft.split("\n").length));
  const chrome = 1 + (wide ? 0 : 1) + 1 + boxLines + (note ? 1 : 0);
  const chatH = Math.max(2, rows - chrome);

  const chat = (
    <Box flexDirection="column" width={mainW}>
      <ChatLines
        session={session}
        messages={state.history[session.id] ?? []}
        width={mainW}
        height={chatH}
        active={active && tab === "chat"}
        more={state.historyMore[session.id] === true}
        loadOlder={() => actions.loadOlder(session.id)}
      />
      <Rule width={mainW} />
      <Box>
        <Text {...(c.entry ? { color: c.entry } : {})}>{ascii ? "> " : "› "}</Text>
        <Box width={Math.max(4, mainW - 2)}>
          <TextBox
            value={draft}
            onChange={setDraft}
            onSubmit={send}
            focus={active && tab === "chat" && boxFocus}
            onFocusRequest={() => setBoxFocus(true)}
            multiline
            placeholder={
              boxFocus ? `Message ${session.name}…` : `Press Enter to message ${session.name}`
            }
          />
        </Box>
      </Box>
      {note ? (
        <Ell width={mainW} color={c.info}>
          {note}
        </Ell>
      ) : null}
    </Box>
  );

  const bodyH = rows - 2;
  return (
    <Box flexDirection="column" width={columns}>
      <Box width={frameW}>
        <Box width={headWidth}>
          <Ell width={headWidth} bold>
            {left}
          </Ell>
        </Box>
        <Box flexGrow={1} />
        <Text {...(statusColor(status.kind, c) ? { color: statusColor(status.kind, c) } : {})}>
          {right}
        </Text>
      </Box>
      {wide ? (
        <Box>
          <Box width={split.mainW} flexShrink={0}>
            {chat}
          </Box>
          <Pane width={panelW} height={rows - 1}>
            <LiveView
              session={session}
              actions={actions}
              active={active}
              width={paneInner(panelW)}
              height={Math.max(4, Math.floor(bodyH / 2))}
            />
            <Box marginTop={1} flexDirection="column">
              <InfoPanel session={session} width={paneInner(panelW)} />
            </Box>
          </Pane>
        </Box>
      ) : (
        <>
          <Box gap={2}>
            {TABS.map((t) => (
              <Hit key={t.id} onClick={() => setTab(t.id)} isActive={active}>
                <Text
                  {...(t.id === tab
                    ? { bold: true, underline: true, ...(c.ink ? { color: c.ink } : {}) }
                    : quiet(c))}
                >
                  {t.title}
                </Text>
              </Hit>
            ))}
            <Text {...quiet(c)}>Tab switches</Text>
          </Box>
          {tab === "chat" ? chat : null}
          {tab === "live" ? (
            <LiveView
              session={session}
              actions={actions}
              active={active}
              width={columns}
              height={Math.max(3, rows - 2)}
            />
          ) : null}
          {tab === "info" ? <InfoPanel session={session} width={columns} /> : null}
        </>
      )}
    </Box>
  );
}

/* ---------- status words ---------- */

export type StatusKind = "new" | "working" | "asking" | "waiting" | "offline";

/** The word for a session's state. State is always in the word, never in colour alone. */
export function statusWord(s: Session): { text: string; kind: StatusKind } {
  if (s.status === "offline") {
    const r = relCompact(s.lastSeenAt);
    return { text: r === "" || r === "now" ? "offline" : `offline ${r}`, kind: "offline" };
  }
  if ((s.unreadCount ?? 0) > 0) return { text: `${s.unreadCount} new`, kind: "new" };
  if (s.status === "busy") return { text: "working", kind: "working" };
  if (s.status === "waiting_on_question") return { text: "asking", kind: "asking" };
  return { text: "waiting", kind: "waiting" };
}

export function statusColor(kind: StatusKind, c: Colours): string | undefined {
  if (kind === "new" || kind === "asking") return c.stamp;
  if (kind === "working") return c.info;
  return c.quiet;
}

/* ---------- chat ---------- */

interface ChatLine {
  key: string;
  text: string;
  own: boolean;
  head?: boolean;
  tail?: boolean;
  marker?: boolean;
}

function ChatLines({
  session,
  messages,
  width,
  height,
  active,
  more,
  loadOlder,
}: {
  session: Session;
  messages: Message[];
  width: number;
  height: number;
  /** PgUp/PgDn/Home/End scroll the chat while true. */
  active: boolean;
  /** There are older messages than the ones held. */
  more: boolean;
  loadOlder(): Promise<boolean>;
}) {
  const { c, ascii } = useTheme();
  const mouse = useMouseEnabled();
  const handle = useRef<ScrollViewHandle>(null);
  const [atBottom, setAtBottom] = useState(true);
  const atBottomRef = useRef(true);
  atBottomRef.current = atBottom;
  const [seen, setSeen] = useState<string | undefined>(undefined);

  const { lines, sorted } = useMemo(() => {
    const sorted = [...messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    let lastMine = -1;
    sorted.forEach((m, i) => {
      if (isFromOwner(m)) lastMine = i;
    });
    const out: ChatLine[] = [];
    if (more && sorted.length > 0) {
      out.push({ key: "more", text: "Scroll up for older messages", own: false, marker: true });
    }
    sorted.forEach((m, i) => {
      const own = isFromOwner(m);
      const who = own ? "you" : (m.fromName ?? session.name);
      out.push({ key: `${m.id}h`, text: `${clockTime(m.createdAt)} ${who}`, own, head: true });
      wrapLines(messageText(m), width).forEach((t, j) => {
        out.push({ key: `${m.id}b${j}`, text: t, own });
      });
      if (i === lastMine && (session.unreadCount ?? 0) === 0) {
        out.push({ key: `${m.id}s`, text: `${ascii ? "ok" : "✓"} seen`, own: false, tail: true });
      }
    });
    return { lines: out, sorted };
  }, [messages, more, session.name, session.unreadCount, width, ascii]);

  // What arrived since you scrolled up. Your own messages jump you to the bottom instead.
  const newest = sorted[sorted.length - 1];
  useEffect(() => {
    if (atBottom) setSeen(newest?.id);
  }, [atBottom, newest?.id]);
  useEffect(() => {
    if (newest && isFromOwner(newest)) handle.current?.scrollToBottom();
  }, [newest?.id, newest]);
  const seenAt = seen === undefined ? -1 : sorted.findIndex((m) => m.id === seen);
  const fresh =
    atBottom || seenAt < 0 ? 0 : sorted.slice(seenAt + 1).filter((m) => !isFromOwner(m)).length;

  // Older messages land above what you are reading: keep the same line on screen.
  const first = useRef<{ key: string; at: number } | undefined>(undefined);
  useEffect(() => {
    const real = lines.find((l) => !l.marker);
    const prev = first.current;
    if (!real) {
      first.current = undefined;
      return;
    }
    first.current = { key: real.key, at: lines.indexOf(real) };
    if (!prev || prev.key === real.key || atBottomRef.current) return;
    const was = lines.findIndex((l) => l.key === prev.key);
    if (was > prev.at) handle.current?.scrollBy(was - prev.at);
  }, [lines]);

  const loading = useRef(false);
  const reachTop = useCallback(() => {
    if (!more || loading.current) return;
    loading.current = true;
    loadOlder()
      .catch(() => false)
      .finally(() => {
        loading.current = false;
      });
  }, [more, loadOlder]);

  if (lines.length === 0) {
    return (
      <Box height={height}>
        <Text {...quiet(c)}>No messages yet. Type one below.</Text>
      </Box>
    );
  }
  const room = fresh > 0 ? Math.max(1, height - 1) : height;
  const rows: ReactNode[] = lines.map((l) => (
    <Ell
      key={l.key}
      width={width}
      color={l.own ? c.entry : l.head || l.tail || l.marker ? c.quiet : undefined}
      {...(l.head || l.tail || l.marker ? { dim: !c.quiet } : {})}
    >
      {l.text === "" ? " " : l.text}
    </Ell>
  ));
  // A short chat sits at the bottom, as before.
  const padded: ReactNode[] = [
    ...Array.from({ length: Math.max(0, room - rows.length) }, (_, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: blank filler rows
      <Text key={`pad${i}`}> </Text>
    )),
    ...rows,
  ];
  return (
    <Box flexDirection="column" height={height}>
      <ScrollView
        lines={padded}
        height={room}
        stickToBottom
        isActive={active}
        onAtBottomChange={setAtBottom}
        handleRef={handle}
        onReachTop={reachTop}
      />
      {fresh > 0 ? (
        <Hit onClick={() => handle.current?.scrollToBottom()} isActive={active}>
          <Text bold {...(c.stamp ? { color: c.stamp } : {})}>
            {`${ascii ? "v" : "↓"} ${fresh} new`}
          </Text>
          <Text {...quiet(c)}>{mouse ? "  click or End" : "  End"}</Text>
        </Hit>
      ) : null}
    </Box>
  );
}

/* ---------- live view ---------- */

const PEEK_EVERY_MS = 3_000;

function LiveView({
  session,
  actions,
  active,
  width,
  height,
}: {
  session: Session;
  actions: AppActions;
  active: boolean;
  width: number;
  height: number;
}) {
  const { c } = useTheme();
  const [peek, setPeek] = useState<PeekResult | undefined>();
  const [failed, setFailed] = useState(false);
  const off = session.peekable === false;

  useEffect(() => {
    if (off || !active) return;
    let gone = false;
    const load = () => {
      actions.peek(session.id).then(
        (r) => {
          if (gone) return;
          setPeek(r);
          setFailed(false);
        },
        () => {
          if (!gone) setFailed(true);
        },
      );
    };
    load();
    const id = setInterval(load, PEEK_EVERY_MS);
    return () => {
      gone = true;
      clearInterval(id);
    };
  }, [actions, session.id, off, active]);

  let body: React.ReactNode;
  if (off || (failed && !peek)) {
    body = <Text {...quiet(c)}>This session doesn't share a live view.</Text>;
  } else if (!peek) {
    body = <Text {...quiet(c)}>Looking…</Text>;
  } else if (peek.turns.length === 0) {
    body = <Text {...quiet(c)}>Nothing to show yet.</Text>;
  } else {
    const lines: { key: string; text: string; role: boolean }[] = [];
    peek.turns.forEach((t, i) => {
      const label = t.role === "assistant" ? session.name : t.role === "user" ? "prompt" : "tool";
      lines.push({ key: `${i}r`, text: label, role: true });
      wrapLines(t.text, width).forEach((l, j) => {
        lines.push({ key: `${i}:${j}`, text: l, role: false });
      });
    });
    body = (
      <Box flexDirection="column" height={Math.max(1, height - 1)} justifyContent="flex-end">
        {lines.slice(-(height - 1)).map((l) => (
          <Ell key={l.key} width={width} {...(l.role ? { color: c.quiet } : {})}>
            {l.text === "" ? " " : l.text}
          </Ell>
        ))}
      </Box>
    );
  }
  return (
    <Box flexDirection="column" width={width}>
      <Label>Live view · secrets hidden</Label>
      {body}
    </Box>
  );
}

/* ---------- info ---------- */

function InfoPanel({ session, width }: { session: Session; width: number }) {
  const { c, ascii } = useTheme();
  const row = (label: string, value: string) => (
    <Box key={label}>
      <Box width={12}>
        <Text {...quiet(c)}>{label}</Text>
      </Box>
      <Ell width={Math.max(4, width - 12)}>{value}</Ell>
    </Box>
  );
  const rowsOut = [
    row("Wakes up", wakesUp(session.deliveryTier)),
    row("Auto", session.auto ? "on" : "off"),
  ];
  if (session.autoPausedAt) rowsOut.push(row("Paused", "it hit its auto limit"));
  if (session.autoLimit) rowsOut.push(row("Auto limit", `${session.autoLimit} turns`));
  rowsOut.push(row("Folder", shortPath(session.cwd, Math.max(4, width - 12), ascii)));
  rowsOut.push(row("Started", agoText(session.startedAt)));
  return (
    <Box flexDirection="column" width={width}>
      <Label>Info</Label>
      {rowsOut}
    </Box>
  );
}
