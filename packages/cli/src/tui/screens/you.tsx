/** Screen 2: what needs the owner. Questions, permission requests and messages. */
import type { Message, Ticket } from "@conveno/protocol";
import { Box, Text, useInput } from "ink";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { KeyHint, ScreenProps } from "../contract.js";
import {
  Card,
  Ell,
  Label,
  Pane,
  paneInner,
  plain,
  Row,
  splitWidths,
  TextBox,
  useTheme,
} from "../ui.js";
import { Hit } from "./kit.js";
import { clockTime, isFromOwner, messageText, wrapLines } from "./session-view.js";

/** Cards stop growing here, so they stay readable on a very wide terminal. */
const MAX_MAIN = 110;

const quiet = (c: { quiet?: string | undefined }) =>
  c.quiet ? { color: c.quiet } : { dimColor: true };

/** `m:ss` left until `iso`, or undefined when there is no time limit. */
function timeLeft(iso: string | undefined, now: number): string | undefined {
  if (!iso) return undefined;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return undefined;
  const s = Math.max(0, Math.ceil((t - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function sameDay(iso: string | undefined, now: number): boolean {
  if (!iso) return false;
  const a = new Date(iso);
  const b = new Date(now);
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

type Typed = { kind: "answer"; ticket: Ticket } | { kind: "reply"; message: Message };

interface Item {
  key: string;
  height: number;
  node: ReactNode;
}

export default function You(props: ScreenProps) {
  const {
    state,
    actions,
    layout,
    rows,
    columns,
    active,
    setKeys,
    setCommands,
    toast,
    setTyping,
    claimKeys,
  } = props;
  const { c, ascii } = useTheme();
  const wide = layout === "wide";
  const [selKey, setSelKey] = useState<string | undefined>(
    props.focus ? `t:${props.focus}` : undefined,
  );
  const [typed, setTyped] = useState<Typed | undefined>(undefined);
  const [draft, setDraft] = useState("");
  const [now, setNow] = useState(() => Date.now());

  const nameOf = (id: string, fallback?: string) =>
    fallback ?? state.sessions.find((s) => s.id === id)?.name ?? "a session";

  const open = useMemo(
    () =>
      state.tickets
        .filter((t) => t.status === "open")
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [state.tickets],
  );
  const inbox = useMemo(
    () =>
      state.inbox
        .filter((m) => !isFromOwner(m))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [state.inbox],
  );
  const order = useMemo(
    () => [...open.map((t) => `t:${t.id}`), ...inbox.map((m) => `m:${m.id}`)],
    [open, inbox],
  );
  const selIndex = Math.max(0, order.indexOf(selKey ?? ""));
  const curKey = order[selIndex];
  const curTicket = curKey?.startsWith("t:") ? open.find((t) => `t:${t.id}` === curKey) : undefined;
  const curMessage = curKey?.startsWith("m:")
    ? inbox.find((m) => `m:${m.id}` === curKey)
    : undefined;

  // The countdown on permission requests ticks once a second.
  const hasPermission = open.some((t) => t.kind === "permission");
  useEffect(() => {
    if (!hasPermission) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [hasPermission]);

  // Digits answer a question with options, so only those digits stay out of the shell's way.
  const optionCount =
    !typed && curTicket && curTicket.kind !== "permission" ? (curTicket.options?.length ?? 0) : 0;
  const claimsDigits = optionCount > 0;
  const typing = active && typed !== undefined;
  useEffect(() => {
    setTyping(typing);
    return () => setTyping(false);
  }, [typing, setTyping]);
  useEffect(() => {
    const keys = active
      ? Array.from({ length: Math.min(optionCount, 9) }, (_, i) => String(i + 1))
      : [];
    claimKeys(keys);
    return () => claimKeys([]);
  }, [active, optionCount, claimKeys]);

  // Showing a message is reading it: tell the daemon, so the unread count goes down.
  const acked = useRef(new Set<string>());
  useEffect(() => {
    if (!active || state.unread === 0) return;
    const ids = inbox.map((m) => m.id).filter((id) => !acked.current.has(id));
    if (ids.length === 0) return;
    for (const id of ids) acked.current.add(id);
    actions.markRead(ids).catch(() => {
      for (const id of ids) acked.current.delete(id);
    });
  }, [active, state.unread, inbox, actions]);

  useEffect(() => {
    const keys: KeyHint[] = typed
      ? [
          { key: "⏎", label: "send" },
          { key: "Esc", label: "cancel" },
        ]
      : [{ key: "↑↓", label: "move" }];
    if (!typed) {
      if (curTicket?.kind === "permission") {
        keys.push({ key: "y", label: "allow once" }, { key: "n", label: "deny" });
      } else if (curTicket) {
        if (claimsDigits) keys.push({ key: "1-9", label: "answer" });
        keys.push({ key: "⏎", label: "type an answer" });
      } else if (curMessage) keys.push({ key: "⏎", label: "reply" });
    }
    setKeys(keys);
  }, [setKeys, typed, curTicket, curMessage, claimsDigits]);

  useEffect(() => {
    setCommands([]);
  }, [setCommands]);

  const done = (text: string) => {
    setTyped(undefined);
    setDraft("");
    toast(text);
  };
  const failed = () => toast("That didn't go through. Try again.", "error");

  const answer = (t: Ticket, text: string) =>
    actions.answerTicket(t.id, text).then(() => done("Sent"), failed);
  const decide = (t: Ticket, allow: boolean) =>
    actions.decide(t.id, allow).then(() => done(allow ? "Allowed" : "Denied"), failed);

  const submit = (text: string) => {
    const t = text.trim();
    if (!typed || t === "") return;
    if (typed.kind === "answer") {
      void answer(typed.ticket, t);
    } else {
      const to = typed.message.fromName;
      if (!to) return toast("You can't reply to that one.", "warn");
      const id = typed.message.id;
      actions.send(to, t).then(() => {
        done("Sent");
        acked.current.add(id);
        actions.markRead([id]).catch(() => undefined);
      }, failed);
    }
  };

  const step = (d: number) =>
    setSelKey((prev) => {
      const at = Math.max(0, order.indexOf(prev ?? order[0] ?? ""));
      return order[Math.max(0, Math.min(order.length - 1, at + d))];
    });
  // A click on an item selects it. Clicking while a text box is open closes the box first.
  const pick = (key: string) => {
    if (typed) {
      setTyped(undefined);
      setDraft("");
    }
    setSelKey(key);
  };

  useInput(
    (input, key) => {
      if (typed) {
        if (key.escape) {
          setTyped(undefined);
          setDraft("");
        }
        return;
      }
      if (key.upArrow || key.downArrow) {
        return step(key.upArrow ? -1 : 1);
      }
      if (key.return) {
        if (curTicket && curTicket.kind !== "permission")
          setTyped({ kind: "answer", ticket: curTicket });
        else if (curMessage) setTyped({ kind: "reply", message: curMessage });
        return;
      }
      if (curTicket?.kind === "permission") {
        if (input === "y") void decide(curTicket, true);
        else if (input === "n") void decide(curTicket, false);
        return;
      }
      if (curTicket && claimsDigits && /^[1-9]$/.test(input)) {
        const opt = curTicket.options?.[Number(input) - 1];
        if (opt !== undefined) void answer(curTicket, opt);
      }
    },
    { isActive: active },
  );

  const split = splitWidths(columns, wide, { maxMain: MAX_MAIN });
  const listW = wide ? split.mainW - 2 : Math.min(columns, MAX_MAIN);
  const inner = listW - 4; // card border and padding
  const dot = ascii ? "!" : "⚑";

  const textBox = (placeholder: string): ReactNode => (
    <Box>
      <Text {...(c.entry ? { color: c.entry } : {})}>{ascii ? "> " : "› "}</Text>
      <Box width={Math.max(4, inner - 2)}>
        <TextBox
          value={draft}
          onChange={setDraft}
          onSubmit={submit}
          focus={active}
          multiline
          placeholder={placeholder}
        />
      </Box>
    </Box>
  );

  const items: Item[] = [];
  const head = (text: string, first: boolean): ReactNode => (
    <Box marginTop={first ? 0 : 1}>
      <Label>{plain(text, ascii)}</Label>
    </Box>
  );
  if (open.length === 0) {
    items.push({
      key: "none",
      height: 2,
      node: (
        <Box flexDirection="column">
          {head("Needs you · 0", true)}
          <Text {...quiet(c)}>Nothing needs you right now.</Text>
        </Box>
      ),
    });
  }
  open.forEach((t, i) => {
    const key = `t:${t.id}`;
    const isSel = key === curKey;
    const who = nameOf(t.fromSession);
    const accent = isSel ? c.stamp : c.rule;
    const mark = isSel ? (ascii ? "> " : "▸ ") : "  ";
    const editing = typed?.kind === "answer" && typed.ticket.id === t.id;
    const lines: ReactNode[] = [];
    let body = 0;
    if (t.kind === "permission") {
      const left = timeLeft(t.expiresAt, now);
      const cmd = wrapLines(t.question, inner - 2).slice(0, 2);
      body = 2 + cmd.length;
      lines.push(
        <Ell key="t" width={inner} bold color={c.stamp}>
          {`${mark}${dot} Wants to run a command  ${who}`}
        </Ell>,
        <Box key="c" backgroundColor={c.sunken} paddingX={1} flexDirection="column">
          {cmd.map((l, j) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static wrapped lines
            <Ell key={j} width={inner - 2}>
              {l === "" ? " " : l}
            </Ell>
          ))}
        </Box>,
        <Box key="k" width={inner} height={1} overflow="hidden">
          <Hit onClick={() => void decide(t, true)} flexShrink={0} isActive={active}>
            <Text {...quiet(c)}>y allow once</Text>
          </Hit>
          <Text {...quiet(c)}>{"  "}</Text>
          <Hit onClick={() => void decide(t, false)} flexShrink={0} isActive={active}>
            <Text {...quiet(c)}>n deny</Text>
          </Hit>
          <Text {...quiet(c)} wrap="truncate">
            {left ? `  denied by itself in ${left}` : ""}
          </Text>
        </Box>,
      );
    } else {
      const q = wrapLines(t.question, inner).slice(0, 3);
      lines.push(
        <Ell key="t" width={inner} bold color={c.stamp}>
          {plain(`${mark}? Question from ${who} · ${clockTime(t.createdAt)}`, ascii)}
        </Ell>,
        ...q.map((l, j) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static wrapped lines
          <Ell key={`q${j}`} width={inner}>
            {l === "" ? " " : l}
          </Ell>
        )),
      );
      body = 2 + q.length + (editing ? draft.split("\n").length - 1 : 0);
      const options = t.options ?? [];
      const typeOwn = () => {
        setSelKey(key);
        setDraft("");
        setTyped({ kind: "answer", ticket: t });
      };
      if (editing) lines.push(<Box key="b">{textBox("Type your answer…")}</Box>);
      else
        lines.push(
          <Box key="o" width={inner} height={1} overflow="hidden">
            {options.map((o, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: options are positional
              <Box key={j} flexShrink={0}>
                <Hit onClick={() => void answer(t, o)} flexShrink={0} isActive={active}>
                  <Text {...quiet(c)}>{`[${j + 1}] ${o}`}</Text>
                </Hit>
                <Text {...quiet(c)}> </Text>
              </Box>
            ))}
            <Hit onClick={typeOwn} flexShrink={0} isActive={active}>
              <Text {...quiet(c)} wrap="truncate">
                {options.length > 0 ? "  or type your own" : "Press Enter to type an answer"}
              </Text>
            </Hit>
          </Box>,
        );
    }
    const height = body + 2;
    items.push({
      key,
      height: height + (i === 0 ? 1 : 0),
      node: (
        <Box flexDirection="column">
          {i === 0 ? head(`Needs you · ${open.length}`, true) : null}
          <Hit onClick={() => pick(key)} isActive={active}>
            <Card accent={accent} width={listW}>
              {lines}
            </Card>
          </Hit>
        </Box>
      ),
    });
  });
  inbox.forEach((m, i) => {
    const key = `m:${m.id}`;
    const isSel = key === curKey;
    const who = m.fromName ?? nameOf(m.from);
    const editing = typed?.kind === "reply" && typed.message.id === m.id;
    const line = `${isSel ? (ascii ? "> " : "▸ ") : "  "}${clockTime(m.createdAt)} ${who}  ${messageText(m)}`;
    items.push({
      key,
      height: (i === 0 ? 2 : 0) + 1 + (editing ? 1 : 0),
      node: (
        <Box flexDirection="column">
          {i === 0 ? head(`Messages · ${inbox.length}`, false) : null}
          <Hit
            onClick={() => {
              setSelKey(key);
              setDraft("");
              setTyped({ kind: "reply", message: m });
            }}
            isActive={active}
          >
            <Row width={listW} selected={isSel}>
              <Ell width={listW} bold={isSel}>
                {line}
              </Ell>
            </Row>
          </Hit>
          {editing ? <Box paddingLeft={2}>{textBox(`Reply to ${who}…`)}</Box> : null}
        </Box>
      ),
    });
  });
  if (inbox.length === 0) {
    items.push({
      key: "nomsg",
      height: 3,
      node: (
        <Box flexDirection="column">
          {head("Messages · 0", false)}
          <Text {...quiet(c)}>No messages yet.</Text>
        </Box>
      ),
    });
  }

  // Keep the selected item in view.
  const selItem = Math.max(
    0,
    items.findIndex((x) => x.key === curKey),
  );
  let start = 0;
  const sum = (a: number, b: number) => items.slice(a, b).reduce((n, x) => n + x.height, 0);
  while (start < selItem && sum(start, selItem + 1) > rows) start++;
  const shown: Item[] = [];
  let used = 0;
  for (const it of items.slice(start)) {
    if (used + it.height > rows && shown.length > 0) break;
    shown.push(it);
    used += it.height;
  }

  return (
    <Box width={columns} height={rows}>
      <Hit
        flexDirection="column"
        width={wide ? split.mainW : listW}
        flexShrink={0}
        onWheel={(d) => {
          if (!typed) step(d < 0 ? -1 : 1);
        }}
        isActive={active}
      >
        {shown.map((it) => (
          <Box key={it.key}>{it.node}</Box>
        ))}
      </Hit>
      {wide ? (
        <Pane width={split.panelW} height={rows}>
          <SidePanel
            state={state}
            width={paneInner(split.panelW)}
            now={now}
            nameOf={nameOf}
            active={active}
            onPick={pick}
          />
        </Pane>
      ) : null}
    </Box>
  );
}

function SidePanel({
  state,
  width,
  now,
  nameOf,
  active,
  onPick,
}: {
  state: ScreenProps["state"];
  width: number;
  now: number;
  nameOf(id: string): string;
  active: boolean;
  onPick(key: string): void;
}) {
  const { c, ascii } = useTheme();
  const open = state.tickets.filter((t) => t.status === "open");
  const doneToday = state.tickets.filter(
    (t) => t.status !== "open" && sameDay(t.answeredAt ?? t.createdAt, now),
  );
  const tick = ascii ? "ok" : "✓";
  return (
    <Box width={width} flexDirection="column">
      <Label>{`Open · ${open.length}`}</Label>
      {open.length === 0 ? <Text {...quiet(c)}>Nothing open.</Text> : null}
      {open.slice(0, 6).map((t) => (
        <Hit key={t.id} onClick={() => onPick(`t:${t.id}`)} isActive={active}>
          <Ell width={width} color={c.stamp}>
            {`${t.kind === "permission" ? (ascii ? "!" : "⚑") : "?"} ${nameOf(t.fromSession)}  ${t.question}`}
          </Ell>
        </Hit>
      ))}
      <Box marginTop={1}>
        <Label>{`Done today · ${doneToday.length}`}</Label>
      </Box>
      {doneToday.length === 0 ? <Text {...quiet(c)}>Nothing yet.</Text> : null}
      {doneToday.slice(0, 6).map((t) => (
        <Ell key={t.id} width={width} color={c.quiet}>
          {`${tick} ${nameOf(t.fromSession)}  ${t.question}`}
        </Ell>
      ))}
      <Box marginTop={1}>
        <Text {...quiet(c)}>Your answer goes straight back, and the session carries on.</Text>
      </Box>
    </Box>
  );
}
