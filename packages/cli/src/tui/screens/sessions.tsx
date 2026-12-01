/** Screen 1, the home: every session that is online, on this machine and the owner's others. */
import type { Session } from "@conveno/protocol";
import { Box, Text, useInput } from "ink";
import { useEffect, useMemo, useRef, useState } from "react";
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
  relTime,
  ScrollList,
  shortPath,
  splitWidths,
  Row as TableRow,
  TextBox,
  useTheme,
} from "../ui.js";
import { Hit } from "./kit.js";

const STATUS_WIDTH = 10;
const GAP = 2;

/** Column widths for the list. The name takes what it needs, the folder takes the rest. */
export function listColumns(width: number, longestName: number): { name: number; folder: number } {
  // marker 2, lead 2, chip, status, and a gap after every column but the last.
  const fixed = 2 + 2 + (CHIP_WIDTH + GAP) + STATUS_WIDTH + 2 * GAP;
  let name = Math.max(12, Math.min(32, longestName + 1));
  let folder = width - fixed - name;
  if (folder < 10) {
    name = Math.max(8, name - (10 - folder));
    folder = width - fixed - name;
  }
  return { name, folder: Math.max(0, folder) };
}
/** Letters that are keys on this screen. A word starting with one of them needs `f` first. */
const BOUND = new Set(["m", "n", "l", "r", "x", "q", "f"]);

type Row = { t: "head"; key: string; text: string; synced: boolean } | { t: "session"; s: Session };

/** What the bottom line is doing: nothing, asking about a stop, or taking text. */
type Mode =
  | { kind: "stop"; s: Session }
  | { kind: "message"; s: Session }
  | { kind: "rename"; s: Session };

const quiet = (c: { quiet?: string | undefined }) =>
  c.quiet ? { color: c.quiet } : { dimColor: true };

/** `working` or `idle`. State is always in the word, never in colour alone. */
export const statusWord = (s: Session): string => (s.status === "busy" ? "working" : "idle");

/** "41m ago", "just now". */
export function agoText(iso: string): string {
  const r = relTime(iso);
  if (r === "") return "";
  if (r === "now") return "just now";
  return r.endsWith("ago") ? r : `${r} ago`;
}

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
  const [mode, setMode] = useState<Mode | undefined>(undefined);
  const [draft, setDraft] = useState("");
  const sending = useRef(false);

  const groups = useMemo(() => {
    const live = state.sessions.filter((s) => s.status !== "offline");
    return groupSessions(filter ? live.filter((s) => matches(s, filter)) : live);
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
  const filtering = filter !== undefined;
  const taking = mode?.kind === "message" || mode?.kind === "rename";

  const typing = active && (taking || filtering);
  useEffect(() => {
    setTyping(typing);
    return () => setTyping(false);
  }, [typing, setTyping]);
  // The stop question owns y and n, and nothing else.
  const asking = active && mode?.kind === "stop";
  useEffect(() => {
    claimKeys(asking ? ["y", "n"] : []);
    return () => claimKeys([]);
  }, [asking, claimKeys]);

  useEffect(() => {
    const keys: KeyHint[] = taking
      ? [
          { key: "⏎", label: "send" },
          { key: "Esc", label: "cancel" },
        ]
      : [
          { key: "↑↓", label: "move" },
          { key: "l", label: "make lead" },
          { key: "m", label: "message" },
          { key: "r", label: "rename" },
          { key: "x", label: "stop" },
          { key: "n", label: "new" },
          { key: "f", label: "filter" },
        ];
    setKeys(keys);
  }, [setKeys, taking]);

  const local = (s: Session): boolean => {
    if (!s.remote) return true;
    toast("That session is on another machine. Change it there.", "warn");
    return false;
  };

  function makeLead(s: Session) {
    if (!local(s)) return;
    const done = s.isOrchestrator ? actions.clearLead() : actions.setLead(s.id);
    done.then(
      () => toast(s.isOrchestrator ? "No lead now" : `${s.name} is the lead`),
      () => toast("Couldn't change the lead. Try again.", "error"),
    );
  }

  function askStop(s: Session) {
    if (!local(s)) return;
    if (!s.spawned) return toast("Conveno didn't start this one. Close it where it runs.", "warn");
    setMode({ kind: "stop", s });
  }

  function startText(kind: "message" | "rename", s: Session) {
    if (kind === "rename" && !local(s)) return;
    setDraft(kind === "rename" ? s.name : "");
    setMode({ kind, s });
  }

  function stop(s: Session) {
    actions.stop(s.id).then(
      () => toast(`Stopped ${s.name}`),
      (e: unknown) => toast(e instanceof Error ? e.message : `Couldn't stop ${s.name}.`, "error"),
    );
  }

  function submit(text: string) {
    const t = text.trim();
    if (!mode || t === "" || sending.current) return;
    const { kind, s } = mode;
    if (kind === "stop") return;
    sending.current = true;
    const done = kind === "message" ? actions.send(s.name, t) : actions.rename(s.id, t);
    done
      .then(
        () => {
          setMode(undefined);
          setDraft("");
          toast(
            kind === "message"
              ? s.status === "busy"
                ? `Sent to ${s.name}. It gets this when it finishes its step.`
                : `Sent to ${s.name}`
              : `Renamed to ${t}`,
          );
        },
        (e: unknown) =>
          toast(
            kind === "message"
              ? "Couldn't send that. Try again."
              : e instanceof Error
                ? e.message
                : "Couldn't rename it. Try again.",
            "error",
          ),
      )
      .finally(() => {
        sending.current = false;
      });
  }

  // The palette commands run the latest handlers without being rebuilt on every render.
  const fn = useRef({ makeLead, askStop, startText });
  fn.current = { makeLead, askStop, startText };
  useEffect(() => {
    const cmds: Command[] = [
      { id: "sessions-new", label: "Start a new worker", key: "n", run: () => go("new") },
    ];
    if (selected) {
      const s = selected;
      cmds.push(
        {
          id: "sessions-lead",
          label: s.isOrchestrator ? "Clear the lead" : `Make ${s.name} the lead`,
          key: "l",
          run: () => fn.current.makeLead(s),
        },
        {
          id: "sessions-message",
          label: `Message ${s.name}`,
          key: "m",
          run: () => fn.current.startText("message", s),
        },
        {
          id: "sessions-rename",
          label: `Rename ${s.name}`,
          key: "r",
          run: () => fn.current.startText("rename", s),
        },
      );
      if (s.spawned && !s.remote) {
        cmds.push({
          id: "sessions-stop",
          label: `Stop ${s.name}`,
          key: "x",
          run: () => fn.current.askStop(s),
        });
      }
    }
    cmds.push({
      id: "sessions-filter",
      label: "Filter sessions",
      key: "f",
      run: () => setFilter(""),
    });
    setCommands(cmds);
  }, [setCommands, go, selected]);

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
      if (mode?.kind === "stop") {
        if (input === "y") stop(mode.s);
        setMode(undefined);
        return;
      }
      if (key.upArrow) return move(-1);
      if (key.downArrow) return move(1);
      if (filtering) {
        if (key.escape) return setFilter(undefined);
        if (key.return) return;
        if (key.backspace || key.delete) {
          return setFilter(
            filter && filter.length > 1 ? filter.slice(0, -1) : filter === "" ? undefined : "",
          );
        }
        if (input && !key.ctrl && !key.meta && !key.tab) setFilter((f) => (f ?? "") + input);
        return;
      }
      if (key.return) {
        if (selected) startText("message", selected);
        return;
      }
      if (key.ctrl || key.meta || key.tab || key.escape || input.length !== 1) return;
      if (input === "m" && selected) return startText("message", selected);
      if (input === "r" && selected) return startText("rename", selected);
      if (input === "l" && selected) return makeLead(selected);
      if (input === "x" && selected) return askStop(selected);
      if (input === "n") return go("new");
      if (input === "f") return setFilter("");
      // Any other letter starts the filter. Digits, `/`, `?` and `q` stay global.
      if (/\p{L}/u.test(input) && !BOUND.has(input.toLowerCase())) setFilter(input);
    },
    { isActive: active && !taking },
  );

  if (state.sessions.length === 0) {
    return (
      <Box flexDirection="column" paddingTop={1}>
        <Text {...quiet(c)}>
          Nothing is running yet. Open one of your CLIs, or press n to start one.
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
    setMode(undefined);
    setSelectedId(s.id);
    if (isSel || double) startText("message", s);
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
    const lead = s.isOrchestrator;
    return (
      <Hit onClick={(e) => clickRow(s, isSel, e.double)} isActive={active && !taking}>
        <TableRow width={listW} selected={isSel}>
          <Cell w={2} gap={0} color={c.entry}>
            {isSel ? (ascii ? "> " : "▸ ") : "  "}
          </Cell>
          <Cell w={2} gap={0} color={lead ? c.entry : c.quiet}>
            {lead ? `${dot} ` : `${mid} `}
          </Cell>
          <Cell w={nameW + GAP} bold={isSel}>
            {s.name}
          </Cell>
          <Box width={CHIP_WIDTH + GAP} flexShrink={0}>
            <Chip cli={s.cli} />
          </Box>
          <Cell w={folderW + GAP} color={c.quiet}>
            {shortPath(s.cwd, folderW - GAP, ascii)}
          </Cell>
          <Cell w={STATUS_WIDTH} gap={0} color={s.status === "busy" ? c.info : c.quiet}>
            {statusWord(s)}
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

  let bottom: React.ReactNode;
  if (mode?.kind === "stop") {
    const target = mode.s;
    bottom = (
      <Box>
        <Text bold {...(c.stamp ? { color: c.stamp } : {})}>
          {`Stop ${target.name}? `}
        </Text>
        <Hit
          onClick={() => {
            stop(target);
            setMode(undefined);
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
        <Hit onClick={() => setMode(undefined)} isActive={active}>
          <Text bold {...(c.stamp ? { color: c.stamp } : {})}>
            n
          </Text>
        </Hit>
      </Box>
    );
  } else if (mode) {
    const label = mode.kind === "message" ? `Message ${mode.s.name}` : `Rename ${mode.s.name} to`;
    bottom = (
      <Box>
        <Text {...quiet(c)}>{`${label} `}</Text>
        <Box flexGrow={1}>
          <TextBox
            value={draft}
            onChange={setDraft}
            onSubmit={submit}
            onCancel={() => {
              setMode(undefined);
              setDraft("");
            }}
            focus={active}
            placeholder={mode.kind === "message" ? "Type, then Enter" : "A new name"}
          />
        </Box>
      </Box>
    );
  } else if (filtering) {
    bottom = (
      <Text>
        <Text {...quiet(c)}>Filter </Text>
        <Text bold>{filter}</Text>
        <Text inverse> </Text>
        <Text {...quiet(c)}>{`   Esc clears`}</Text>
      </Text>
    );
  } else {
    const variants = [
      `${dot} lead   working = busy right now   idle = ready for a message   type to filter`,
      `${dot} lead   working = busy   type to filter`,
      `${dot} lead   type to filter`,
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
              { w: STATUS_WIDTH, text: "Status", gap: 0 },
            ]}
          />
          {list}
        </Hit>
        {wide ? (
          <Pane width={panelW} height={bodyH}>
            {selected ? <SidePanel session={selected} width={paneInner(panelW)} /> : null}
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

function SidePanel({ session, width }: { session: Session; width: number }) {
  const { c, ascii } = useTheme();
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
        <Label>Right now</Label>
      </Box>
      <Text wrap="truncate-end">{status}</Text>
    </Box>
  );
}
