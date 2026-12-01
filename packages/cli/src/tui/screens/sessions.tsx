/** Screen 1, the home: every session on this machine and the owner's other machines. */
import type { Session } from "@conveno/protocol";
import { Box, Text, useInput } from "ink";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Command, KeyHint, ScreenProps } from "../contract.js";
import {
  Cell,
  CHIP_WIDTH,
  Chip,
  Ell,
  HeaderRow,
  Label,
  Pane,
  paneInner,
  plain,
  Rule,
  ScrollList,
  shortPath,
  splitWidths,
  Row as TableRow,
  useTheme,
} from "../ui.js";
import { Hit } from "./kit.js";
import {
  agoText,
  clockTime,
  isFromOwner,
  messageText,
  SessionView,
  statusColor,
  statusWord,
  wrapLines,
} from "./session-view.js";

const STATUS_WIDTH = 12;
const AUTO_WIDTH = 4;
const GAP = 2;

/** Column widths for the list. The name takes what it needs, the folder takes the rest. */
export function listColumns(width: number, longestName: number): { name: number; folder: number } {
  // marker 2, lead 2, chip, status, auto, and a gap after every column but the last.
  const fixed = 2 + 2 + (CHIP_WIDTH + GAP) + (STATUS_WIDTH + GAP) + AUTO_WIDTH + 2 * GAP;
  let name = Math.max(12, Math.min(32, longestName + 1));
  let folder = width - fixed - name;
  if (folder < 10) {
    name = Math.max(8, name - (10 - folder));
    folder = width - fixed - name;
  }
  return { name, folder: Math.max(0, folder) };
}
/** Letters that are keys on this screen. A word starting with one of them needs `f` first. */
const BOUND = new Set(["m", "n", "a", "x", "q", "f"]);

type Row = { t: "head"; key: string; text: string; synced: boolean } | { t: "session"; s: Session };

const quiet = (c: { quiet?: string | undefined }) =>
  c.quiet ? { color: c.quiet } : { dimColor: true };

function matches(s: Session, q: string): boolean {
  const needle = q.toLowerCase();
  return [s.name, s.cwd, s.cli, s.deviceName ?? ""].some((x) => x.toLowerCase().includes(needle));
}

/** Sessions grouped by machine: this one first, then the others by name. */
export function groupSessions(
  sessions: Session[],
): { title: string; synced: boolean; items: Session[] }[] {
  const byLead = (a: Session, b: Session) =>
    Number(b.isOrchestrator) - Number(a.isOrchestrator) || a.name.localeCompare(b.name);
  const local = sessions.filter((s) => !s.remote).sort(byLead);
  const remotes = new Map<string, Session[]>();
  for (const s of sessions) {
    if (!s.remote) continue;
    const k = s.deviceName ?? "OTHER PC";
    remotes.set(k, [...(remotes.get(k) ?? []), s]);
  }
  const groups: { title: string; synced: boolean; items: Session[] }[] = [];
  if (local.length > 0) groups.push({ title: "THIS PC", synced: false, items: local });
  for (const k of [...remotes.keys()].sort()) {
    groups.push({
      title: k.toUpperCase(),
      synced: true,
      items: (remotes.get(k) ?? []).sort(byLead),
    });
  }
  return groups;
}

export default function Sessions(props: ScreenProps) {
  const {
    state,
    actions,
    layout,
    rows,
    columns,
    active,
    setKeys,
    setCommands,
    go,
    toast,
    setTyping,
    claimKeys,
  } = props;
  const { c, ascii } = useTheme();
  const wide = layout === "wide";

  const [selectedId, setSelectedId] = useState<string | undefined>(props.focus);
  const [filter, setFilter] = useState<string | undefined>(undefined);
  const [confirm, setConfirm] = useState<Session | undefined>(undefined);
  const [view, setView] = useState<{ id: string; focusBox: boolean } | undefined>(undefined);

  const groups = useMemo(() => {
    const list = filter ? state.sessions.filter((s) => matches(s, filter)) : state.sessions;
    return groupSessions(list);
  }, [state.sessions, filter]);
  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const rowsList = useMemo<Row[]>(
    () =>
      groups.flatMap<Row>((g) => [
        {
          t: "head",
          key: `h:${g.title}`,
          text: `${g.title} · ${g.items.length}`,
          synced: g.synced,
        },
        ...g.items.map((s): Row => ({ t: "session", s })),
      ]),
    [groups],
  );
  const found = flat.findIndex((s) => s.id === selectedId);
  const selIndex = Math.max(found, 0);
  const selected: Session | undefined = flat[selIndex];
  const selRow = rowsList.findIndex((r) => r.t === "session" && r.s.id === selected?.id);
  const viewSession = view ? state.sessions.find((s) => s.id === view.id) : undefined;
  const filtering = filter !== undefined;

  // The side panel shows the latest messages, so fetch them for whoever is selected.
  const selectedKey = selected?.id;
  useEffect(() => {
    if (!wide || !selectedKey) return;
    void actions.loadHistory(selectedKey).catch(() => undefined);
  }, [wide, selectedKey, actions]);

  const typing = active && !viewSession && filtering;
  useEffect(() => {
    setTyping(typing);
    return () => setTyping(false);
  }, [typing, setTyping]);
  // The stop question owns y and n, and nothing else.
  const asking = active && !viewSession && confirm !== undefined;
  useEffect(() => {
    claimKeys(asking ? ["y", "n"] : []);
    return () => claimKeys([]);
  }, [asking, claimKeys]);

  useEffect(() => {
    const keys: KeyHint[] = viewSession
      ? [
          { key: "⏎", label: "send" },
          { key: "Tab", label: "switch tab" },
          { key: "Esc", label: "back" },
        ]
      : [
          { key: "↑↓", label: "move" },
          { key: "⏎", label: "open" },
          { key: "m", label: "message" },
          { key: "n", label: "new worker" },
          { key: "a", label: "auto" },
          { key: "x", label: "stop" },
          { key: "f", label: "filter" },
        ];
    setKeys(keys);
  }, [setKeys, viewSession]);

  const setAuto = useCallback(
    (s: Session) => {
      const on = !s.auto;
      actions.setAuto(s.id, on).then(
        () => toast(`Auto ${on ? "on" : "off"} for ${s.name}`),
        () => toast("Couldn't change auto. Try again.", "error"),
      );
    },
    [actions, toast],
  );

  const selAuto = selected?.auto ?? false;
  useEffect(() => {
    const cmds: Command[] = [
      { id: "sessions-new", label: "Start a new worker", key: "n", run: () => go("new") },
    ];
    if (selected) {
      const s = selected;
      cmds.push(
        {
          id: "sessions-open",
          label: `Open ${s.name}`,
          key: "⏎",
          run: () => setView({ id: s.id, focusBox: false }),
        },
        {
          id: "sessions-message",
          label: `Message ${s.name}`,
          key: "m",
          run: () => setView({ id: s.id, focusBox: true }),
        },
        {
          id: "sessions-auto",
          label: `Turn auto ${selAuto ? "off" : "on"} for ${s.name}`,
          key: "a",
          run: () => setAuto(s),
        },
        { id: "sessions-stop", label: `Stop ${s.name}`, key: "x", run: () => setConfirm(s) },
      );
    }
    cmds.push({
      id: "sessions-filter",
      label: "Filter sessions",
      key: "f",
      run: () => setFilter(""),
    });
    setCommands(cmds);
  }, [setCommands, go, selected, selAuto, setAuto]);

  function stop(s: Session) {
    actions.stop(s.id).then(
      () => toast(`Stopped ${s.name}`),
      () => toast(`Couldn't stop ${s.name}.`, "error"),
    );
  }

  function move(delta: number) {
    if (flat.length === 0) return;
    setSelectedId((prev) => {
      const at = Math.max(
        0,
        flat.findIndex((s) => s.id === prev),
      );
      return flat[Math.max(0, Math.min(flat.length - 1, at + delta))]?.id;
    });
  }

  useInput(
    (input, key) => {
      if (confirm) {
        if (input === "y") stop(confirm);
        setConfirm(undefined);
        return;
      }
      if (key.upArrow) return move(-1);
      if (key.downArrow) return move(1);
      if (key.return) {
        if (selected) setView({ id: selected.id, focusBox: false });
        return;
      }
      if (filtering) {
        if (key.escape) return setFilter(undefined);
        if (key.backspace || key.delete) {
          return setFilter(
            filter && filter.length > 1 ? filter.slice(0, -1) : filter === "" ? undefined : "",
          );
        }
        if (input && !key.ctrl && !key.meta && !key.tab) setFilter((f) => (f ?? "") + input);
        return;
      }
      if (key.ctrl || key.meta || key.tab || key.escape || input.length !== 1) return;
      if (input === "m" && selected) return setView({ id: selected.id, focusBox: true });
      if (input === "n") return go("new");
      if (input === "a" && selected) return setAuto(selected);
      if (input === "x" && selected) return setConfirm(selected);
      if (input === "f") return setFilter("");
      // Any other letter starts the filter. Digits, `/`, `?` and `q` stay global.
      if (/\p{L}/u.test(input) && !BOUND.has(input.toLowerCase())) setFilter(input);
    },
    { isActive: active && !viewSession },
  );

  if (viewSession) {
    return (
      <SessionView
        session={viewSession}
        state={state}
        actions={actions}
        layout={layout}
        rows={rows}
        columns={columns}
        active={active}
        focusBox={view?.focusBox ?? false}
        setTyping={setTyping}
        toast={toast}
        onClose={() => setView(undefined)}
      />
    );
  }

  if (state.sessions.length === 0) {
    return (
      <Box flexDirection="column" paddingTop={1}>
        <Text {...quiet(c)}>
          No sessions yet. Open Claude Code, Codex or another CLI you set up, or press n to start
          one.
        </Text>
      </Box>
    );
  }

  const { mainW, panelW } = splitWidths(columns, wide);
  const listW = wide ? mainW - 2 : columns;
  const bodyH = Math.max(3, rows - 2);
  const listH = Math.max(2, bodyH - 1);
  const dot = ascii ? "*" : "◆";
  const mid = ascii ? "-" : "·";

  const longest = flat.reduce((n, s) => Math.max(n, [...s.name].length), 0);
  const { name: nameW, folder: folderW } = listColumns(listW, longest);

  const clickRow = (s: Session, isSel: boolean, double: boolean) => {
    setConfirm(undefined);
    if (isSel || double) {
      setSelectedId(s.id);
      setView({ id: s.id, focusBox: false });
    } else setSelectedId(s.id);
  };

  const renderRow = (r: Row, isSel: boolean) => {
    if (r.t === "head") {
      return (
        <Box width={listW}>
          <Label>{plain(r.text, ascii)}</Label>
          {r.synced ? <Text {...quiet(c)}>{`  synced`}</Text> : null}
        </Box>
      );
    }
    const s = r.s;
    const st = statusWord(s);
    const off = st.kind === "offline";
    const tone = off ? c.quiet : undefined;
    const sc = off ? c.quiet : statusColor(st.kind, c);
    const lead = s.isOrchestrator;
    return (
      <Hit onClick={(e) => clickRow(s, isSel, e.double)} isActive={active}>
        <TableRow width={listW} selected={isSel}>
          <Cell w={2} gap={0} color={c.entry}>
            {isSel ? (ascii ? "> " : "▸ ") : "  "}
          </Cell>
          <Cell w={2} gap={0} color={lead && !off ? c.entry : c.quiet} dim={off}>
            {lead ? `${dot} ` : `${mid} `}
          </Cell>
          <Cell w={nameW + GAP} bold={isSel} color={tone} dim={off}>
            {s.name}
          </Cell>
          <Box width={CHIP_WIDTH + GAP} flexShrink={0}>
            <Chip cli={s.cli} dim={off} />
          </Box>
          <Cell w={folderW + GAP} color={c.quiet} dim={off}>
            {shortPath(s.cwd, folderW - GAP, ascii)}
          </Cell>
          <Cell w={STATUS_WIDTH + GAP} bold={st.kind === "new"} color={sc} dim={off}>
            {st.text}
          </Cell>
          <Cell w={AUTO_WIDTH} gap={0} color={c.quiet} dim={off}>
            {off ? "" : s.auto ? "on" : "off"}
          </Cell>
        </TableRow>
      </Hit>
    );
  };

  const list =
    flat.length === 0 ? (
      <Text {...quiet(c)}>{`Nothing matches “${filter}”.`}</Text>
    ) : (
      <ScrollList
        items={rowsList}
        selected={Math.max(0, selRow)}
        height={listH}
        keyOf={(r, i) => (r.t === "head" ? r.key : `${r.s.id}:${i}`)}
        renderItem={(r, _sel, i) => renderRow(r, i === selRow)}
      />
    );

  const unreadTotal = state.sessions.reduce((n, s) => n + (s.unreadCount ?? 0), 0);
  let bottom: React.ReactNode;
  if (confirm) {
    bottom = (
      <Box>
        <Text bold {...(c.stamp ? { color: c.stamp } : {})}>
          {`Stop ${confirm.name}? `}
        </Text>
        <Hit
          onClick={() => {
            stop(confirm);
            setConfirm(undefined);
          }}
          isActive={active}
        >
          <Text bold {...(c.stamp ? { color: c.stamp } : {})}>
            y
          </Text>
        </Hit>
        <Text bold {...(c.stamp ? { color: c.stamp } : {})}>
          /
        </Text>
        <Hit onClick={() => setConfirm(undefined)} isActive={active}>
          <Text bold {...(c.stamp ? { color: c.stamp } : {})}>
            n
          </Text>
        </Hit>
      </Box>
    );
  } else if (filtering) {
    bottom = (
      <Text>
        <Text {...quiet(c)}>Filter </Text>
        <Text bold>{filter}</Text>
        <Text inverse> </Text>
        <Text {...quiet(c)}>{`   Esc clears   ⏎ opens`}</Text>
      </Text>
    );
  } else {
    const n = unreadTotal > 0 ? `${unreadTotal} new` : "N new";
    const variants = [
      `${dot} lead session   working = busy right now   ${n} = unread messages   type to filter`,
      `${dot} lead   working = busy   ${n} = unread   type to filter`,
      `${dot} lead   ${n} = unread   type to filter`,
    ];
    const legend = variants.find((v) => [...v].length <= columns) ?? variants[2] ?? "";
    const tail = "type to filter";
    const head = legend.endsWith(tail) ? legend.slice(0, -tail.length) : legend;
    bottom = (
      <Box>
        <Ell width={Math.min([...head].length, Math.max(0, columns - tail.length))} color={c.quiet}>
          {head}
        </Ell>
        {legend.endsWith(tail) ? (
          <Hit onClick={() => setFilter((f) => f ?? "")} isActive={active}>
            <Ell width={tail.length} color={c.quiet}>
              {tail}
            </Ell>
          </Hit>
        ) : null}
      </Box>
    );
  }

  return (
    <Box flexDirection="column" width={columns}>
      <Box height={bodyH}>
        <Hit
          flexDirection="column"
          width={wide ? mainW : columns}
          flexShrink={0}
          onWheel={(d) => move(d < 0 ? -1 : 1)}
          isActive={active}
        >
          <HeaderRow
            width={listW}
            cols={[
              { w: 4, text: "", gap: 0 },
              { w: nameW + GAP, text: "Name" },
              { w: CHIP_WIDTH + GAP, text: "CLI" },
              { w: folderW + GAP, text: "Folder" },
              { w: STATUS_WIDTH + GAP, text: "Status" },
              { w: AUTO_WIDTH, text: "Auto", gap: 0 },
            ]}
          />
          {list}
        </Hit>
        {wide ? (
          <Pane width={panelW} height={bodyH}>
            {selected ? (
              <SidePanel session={selected} state={state} width={paneInner(panelW)} />
            ) : null}
          </Pane>
        ) : null}
      </Box>
      <Box marginLeft={-1}>
        <Rule width={columns + 1} />
      </Box>
      <Box height={1}>{bottom}</Box>
    </Box>
  );
}

function SidePanel({
  session,
  state,
  width,
}: {
  session: Session;
  state: ScreenProps["state"];
  width: number;
}) {
  const { c, ascii } = useTheme();
  const history = [...(state.history[session.id] ?? [])]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(-3);
  const role = session.isOrchestrator ? "lead" : "worker";
  const sep = ascii ? "-" : "·";
  const started = `started ${agoText(session.startedAt)}`;
  const whole = `${role} ${sep} ${shortPath(session.cwd, 200, ascii)} ${sep} ${started}`;
  // One line when it fits; otherwise the folder gets a line of its own.
  const sub =
    [...whole].length <= width
      ? [whole]
      : [`${role} ${sep} ${started}`, shortPath(session.cwd, width, ascii)];
  const status = session.statusText ?? "No update yet.";
  return (
    <Box flexDirection="column" width={width}>
      <Box>
        <Ell width={width - CHIP_WIDTH - 1} bold>
          {session.name}
        </Ell>
        <Text> </Text>
        <Chip cli={session.cli} />
      </Box>
      {sub.map((l) => (
        <Ell key={l} width={width} color={c.quiet}>
          {l}
        </Ell>
      ))}
      <Box marginTop={1}>
        <Label>Latest</Label>
      </Box>
      {history.length === 0 ? (
        <Text {...quiet(c)}>Nothing yet.</Text>
      ) : (
        history.map((m) => (
          <Box key={m.id} flexDirection="column">
            <Ell width={width} color={isFromOwner(m) ? c.entry : c.quiet}>
              {`${clockTime(m.createdAt)} ${isFromOwner(m) ? "you" : (m.fromName ?? session.name)}`}
            </Ell>
            {wrapLines(messageText(m), width)
              .slice(0, 2)
              .map((l, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: static wrapped lines
                <Ell key={i} width={width}>
                  {l === "" ? " " : l}
                </Ell>
              ))}
          </Box>
        ))
      )}
      <Box marginTop={1}>
        <Label>Right now</Label>
      </Box>
      {wrapLines(status, width)
        .slice(0, 3)
        .map((l, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static wrapped lines
          <Ell key={i} width={width}>
            {l === "" ? " " : l}
          </Ell>
        ))}
    </Box>
  );
}
