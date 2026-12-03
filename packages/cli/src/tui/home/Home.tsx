/** The home screen, "the switchboard": your open AI tools as cards joined by wires. */
import { SESSION_NAME_PATTERN } from "@conveno/protocol";
import { Box, type DOMElement, Text, useInput } from "ink";
import { useRef, useState } from "react";
import type { ActivityEntry, Store } from "../contract.js";
import {
  KeyBar,
  type KeyHint,
  Mark,
  TOO_NARROW,
  Toast,
  type ToastTone,
  useTerminalSize,
} from "../kit/index.js";
import { strong, tint, useKit } from "../kit/util.js";
import { sessionLabel, shortName } from "../names.js";
import { cut, TextBox, useWheel } from "../ui.js";
import { WorkerAccessScreen } from "./access.js";
import { AccountScreen } from "./account.js";
import { Board } from "./board.js";
import { ComputersScreen } from "./computers.js";
import type { HomeDeps } from "./deps.js";
import { FixScreen } from "./fix.js";
import { useStoreState } from "./hooks.js";
import { CARD_H, layoutBoard, MAX_WIDTH, modeFor, windowStart } from "./layout.js";
import { Help, Menu } from "./menu.js";
import { WorkerModelsScreen } from "./models.js";
import { UninstallScreen } from "./uninstall.js";
import { clock, orderSessions, type Problem, problemLine, problemsOf, reasonOf } from "./util.js";

type Mode =
  | "board"
  | "menu"
  | "help"
  | "message"
  | "rename"
  | "remove"
  | "lead"
  | "computers"
  | "account"
  | "uninstall"
  | "workers"
  | "models"
  | "fix";

/** Lines of the activity list. */
const ACTIVITY_LINES = 8;

export interface HomeProps {
  store: Store;
  deps: HomeDeps;
  /** A fixed size, for tests and the preview. Otherwise the terminal's. */
  size?: { columns: number; rows: number };
  /** Open the tool picker. */
  onSetup(): void;
  /** Close the app, with a last line to print after the screen is gone. */
  onQuit(farewell?: string): void;
}

function Activity({
  entries,
  width,
  lines,
}: {
  entries: ActivityEntry[];
  width: number;
  lines: number;
}) {
  const k = useKit();
  if (entries.length === 0) {
    return (
      <Text wrap="truncate" {...k.quiet}>
        {cut("Messages between your tools show up here.", width, k.ascii)}
      </Text>
    );
  }
  return (
    <Box flexDirection="column">
      {entries.slice(-lines).map((e) => (
        <Text key={e.id} wrap="truncate" {...k.quiet}>
          {cut(`${clock(e.at)}  ${e.text}`, width, k.ascii)}
        </Text>
      ))}
    </Box>
  );
}

export function Home({ store, deps, size, onSetup, onQuit }: HomeProps) {
  const k = useKit();
  const state = useStoreState(store);
  const term = useTerminalSize();
  const columns = size?.columns ?? term.columns;
  const rows = size?.rows ?? term.rows ?? 30;
  const { actions } = store;

  const [mode, setMode] = useState<Mode>("board");
  const [selId, setSelId] = useState<string | undefined>();
  const [draft, setDraft] = useState("");
  const [toast, setToast] = useState<{ text: string; tone: ToastTone; n: number } | undefined>();
  const [fixing, setFixing] = useState<Problem[]>([]);
  const toasts = useRef(0);
  const startRef = useRef(0);
  const boardRef = useRef<DOMElement>(null);

  const say = (text: string, tone: ToastTone = "ok"): void => {
    toasts.current += 1;
    setToast({ text, tone, n: toasts.current });
  };

  const { lead, others } = orderSessions(state.sessions);
  const ordered = lead ? [lead, ...others] : others;
  const sel = ordered.find((s) => s.id === selId) ?? ordered[0];
  const selIdx = sel ? ordered.indexOf(sel) : -1;
  const problems = problemsOf(state.setup);

  /* ---------- actions ---------- */

  const target = (): typeof sel => {
    if (!sel) say("Nobody is open yet.", "warn");
    return sel;
  };

  const startMessage = (): void => {
    if (!target()) return;
    setDraft("");
    setMode("message");
  };

  const send = async (text: string): Promise<void> => {
    const to = sel;
    const clean = text.trim();
    if (!to || !clean) return;
    setMode("board");
    try {
      await actions.send(to.name, clean);
      say(`Sent to ${sessionLabel(to, state.sessions)}.`);
    } catch (e) {
      say(reasonOf(e, "That did not send."), "error");
    }
  };

  const startLead = (): void => {
    const who = target();
    if (!who) return;
    const label = sessionLabel(who, state.sessions);
    if (who.isOrchestrator) {
      say(`${label} is already in charge.`, "info");
      return;
    }
    if (who.remote) {
      say("That one's on another computer. Pick one here.", "warn");
      return;
    }
    setMode("lead");
  };

  const makeLead = async (): Promise<void> => {
    const who = sel;
    setMode("board");
    if (!who) return;
    const label = sessionLabel(who, state.sessions);
    try {
      await actions.setLead(who.id);
      say(`${label} is in charge now.`);
    } catch (e) {
      say(reasonOf(e), "error");
    }
  };

  const startRename = (): void => {
    const who = target();
    if (!who) return;
    if (who.remote) {
      say("That one's on another computer. Rename it there.", "warn");
      return;
    }
    setDraft(shortName(who.name));
    setMode("rename");
  };

  const rename = async (value: string): Promise<void> => {
    const who = sel;
    const name = value.trim();
    setMode("board");
    if (!who || !name || name === who.name) return;
    if (!SESSION_NAME_PATTERN.test(name)) {
      say("Use lowercase letters, numbers, dots or dashes.", "warn");
      return;
    }
    try {
      await actions.rename(who.id, name);
      say(`Renamed to ${name}.`);
    } catch (e) {
      say(reasonOf(e), "error");
    }
  };

  const startRemove = (): void => {
    const who = target();
    if (!who) return;
    if (who.remote) {
      say("That one's on another computer. Remove it there.", "warn");
      return;
    }
    setMode("remove");
  };

  const remove = async (): Promise<void> => {
    const who = sel;
    setMode("board");
    if (!who) return;
    try {
      await actions.remove(who.id);
      say(`Removed ${who.name}.`);
    } catch (e) {
      say(reasonOf(e, "That did not work."), "error");
    }
  };

  const startFix = (): void => {
    if (problems.length === 0) {
      say("Everything is in order.", "info");
      return;
    }
    setFixing(problems);
    setMode("fix");
  };

  const pick = (id: string): void => {
    setMode("board");
    if (id === "send") startMessage();
    else if (id === "lead") startLead();
    else if (id === "rename") startRename();
    else if (id === "remove") startRemove();
    else if (id === "setup") onSetup();
    else if (
      id === "computers" ||
      id === "account" ||
      id === "uninstall" ||
      id === "workers" ||
      id === "models"
    )
      setMode(id);
    else if (id === "quit") onQuit();
  };

  /* ---------- keys ---------- */

  const move = (to: number): void => {
    const next = ordered[Math.max(0, Math.min(ordered.length - 1, to))];
    if (next) setSelId(next.id);
  };

  useInput((input, key) => {
    if (key.ctrl && input === "c") {
      // A box with text in it clears that first.
      if ((mode === "message" || mode === "rename") && draft !== "") return;
      onQuit();
    }
  });

  useInput(
    (input, key) => {
      if (key.ctrl && input === "p") return setMode("menu");
      if (key.ctrl) return;
      if (key.upArrow) return move(selIdx - 1);
      if (key.downArrow) return move(selIdx + 1);
      if (key.leftArrow) return lead ? setSelId(lead.id) : undefined;
      if (key.rightArrow) {
        const first = others[startRef.current];
        return lead && first ? setSelId(first.id) : undefined;
      }
      if (key.return || input === "m") return startMessage();
      if (input === "l") return startLead();
      if (input === "r") return startRename();
      if (input === "x") return startRemove();
      if (input === "f") return startFix();
      if (input === "/") return setMode("menu");
      if (input === "?") return setMode("help");
      if (input === "q") return onQuit();
    },
    { isActive: mode === "board" },
  );

  // The one-line question before a session is removed.
  useInput(
    (input, key) => {
      if (input === "y" || input === "Y") void remove();
      else if (input === "n" || input === "N" || key.escape || key.return) setMode("board");
    },
    { isActive: mode === "remove" },
  );

  // The one-line question before the lead changes.
  useInput(
    (input, key) => {
      if (input === "y" || input === "Y") void makeLead();
      else if (input === "n" || input === "N" || key.escape || key.return) setMode("board");
    },
    { isActive: mode === "lead" },
  );

  // The wheel moves between cards.
  useWheel(boardRef, (d) => move(selIdx + d), { isActive: mode === "board" });

  /* ---------- other screens ---------- */

  const back = (): void => setMode("board");
  if (mode === "menu") return <Menu onPick={pick} onClose={back} />;
  if (mode === "help") return <Help onClose={back} />;
  if (mode === "computers") return <ComputersScreen store={store} deps={deps} onBack={back} />;
  if (mode === "account") return <AccountScreen store={store} deps={deps} onBack={back} />;
  if (mode === "workers") {
    return (
      <WorkerAccessScreen
        actions={actions}
        onBack={back}
        onSaved={(c) => {
          back();
          say(`Workers now get ${c.access} access.`);
        }}
        onFailed={(e) => {
          back();
          say(reasonOf(e, "That did not save."), "error");
        }}
      />
    );
  }
  if (mode === "models") {
    return (
      <WorkerModelsScreen
        actions={actions}
        height={Math.max(5, rows - 8)}
        onBack={back}
        onSaved={(text) => {
          back();
          say(text);
        }}
        onFailed={(e) => {
          back();
          say(reasonOf(e, "That did not save."), "error");
        }}
      />
    );
  }
  if (mode === "fix") return <FixScreen problems={fixing} actions={actions} onBack={back} />;
  if (mode === "uninstall") {
    return (
      <UninstallScreen
        deps={deps}
        beforeRun={() => store.close()}
        onBack={back}
        onFinish={(farewell) => onQuit(farewell)}
      />
    );
  }

  /* ---------- the board ---------- */

  if (modeFor(columns) === "tiny") {
    return (
      <Box width={columns}>
        <Text wrap="truncate" {...k.ink}>
          {cut(TOO_NARROW, columns, k.ascii)}
        </Text>
      </Box>
    );
  }

  const width = Math.min(columns, MAX_WIDTH) - 2;
  const typing = mode === "message" || mode === "rename";
  const empty = state.sessions.length === 0;
  const hint = !lead && !empty;
  const entries = state.activity;
  let act = Math.min(ACTIVITY_LINES, Math.max(1, entries.length));
  // Top line and its blank, the blank before the activity, the toast line and the key bar.
  const asking = mode === "remove" || mode === "lead";
  const fixed =
    2 + (problems.length > 0 ? 2 : 0) + 1 + (typing || asking ? 1 : 0) + 1 + 1 + (hint ? 1 : 0);
  const need = lead && modeFor(columns) === "compact" ? CARD_H * 2 + 1 : CARD_H;
  while (act > 1 && rows - fixed - act < need) act -= 1;
  const budget = Math.max(CARD_H, rows - fixed - act);

  const selOther = lead ? selIdx - 1 : selIdx;
  const first = layoutBoard({
    columns,
    rows: budget,
    others: others.length,
    hasLead: Boolean(lead),
    start: startRef.current,
  });
  startRef.current = windowStart(
    selOther >= 0 ? selOther : undefined,
    startRef.current,
    first.shown,
    others.length,
  );
  const layout =
    startRef.current === first.start
      ? first
      : layoutBoard({
          columns,
          rows: budget,
          others: others.length,
          hasLead: Boolean(lead),
          start: startRef.current,
        });

  const mine = state.sessions.filter((s) => !s.remote).length;
  const theirs = state.sessions.length - mine;
  const where =
    state.connection === "daemon-down"
      ? "Reconnecting…"
      : `this computer · ${mine} open${theirs > 0 ? ` · ${theirs} on other computers` : ""}`;

  const keys: KeyHint[] = typing
    ? [
        { k: "enter", label: mode === "message" ? "send" : "save" },
        { k: "esc", label: "cancel" },
      ]
    : empty
      ? [
          { k: "/", label: "menu" },
          { k: "?", label: "all keys" },
          { k: "q", label: "quit" },
        ]
      : [
          { k: "↑↓", label: "move" },
          { k: "m", label: "message" },
          { k: "l", label: "lead" },
          { k: "r", label: "rename" },
          { k: "x", label: "remove" },
          ...(problems.length > 0 ? [{ k: "f", label: "fix" }] : []),
          { k: "/", label: "menu" },
          { k: "?", label: "all keys" },
          { k: "q", label: "quit" },
        ];

  return (
    <Box width={columns} height={rows} flexDirection="column" paddingX={1}>
      <Box justifyContent="space-between" width={width}>
        <Text>
          <Mark size="small" />
          <Text {...strong(k)} {...k.ink}>
            {" conveno"}
          </Text>
        </Text>
        <Text wrap="truncate" {...(state.connection === "daemon-down" ? tint(k.c.warn) : k.quiet)}>
          {where}
        </Text>
      </Box>
      <Text> </Text>
      {problems.length > 0 ? (
        <>
          <Text wrap="truncate" {...tint(k.c.warn)}>
            {cut(`${k.ascii ? "!" : "▲"} ${problemLine(problems)}`, width, k.ascii)}
          </Text>
          <Text> </Text>
        </>
      ) : null}
      <Box flexDirection="column" flexGrow={1}>
        {empty ? (
          <Box flexDirection="column">
            <Mark size={rows >= 24 ? "large" : "small"} />
            <Text> </Text>
            <Text {...strong(k)} {...k.ink}>
              No AI tools open yet.
            </Text>
            <Text {...k.quiet}>Open any connected tool and it shows up here.</Text>
          </Box>
        ) : (
          <>
            {hint ? (
              <Text wrap="truncate" {...k.quiet}>
                {cut("No one's in charge. Press l to pick one.", width, k.ascii)}
              </Text>
            ) : null}
            <Box ref={boardRef} flexDirection="column">
              <Board
                layout={layout}
                lead={lead}
                others={others}
                selected={sel?.id}
                message={state.lastMessage}
                onSelect={setSelId}
              />
            </Box>
          </>
        )}
        <Box flexGrow={1} />
        <Text> </Text>
        <Activity entries={entries} width={width} lines={act} />
      </Box>
      {mode === "remove" && sel ? (
        <Text wrap="truncate" {...tint(k.c.warn)}>
          {cut(`Remove ${sel.name} from the list? Its unread messages go too. y/n`, width, k.ascii)}
        </Text>
      ) : null}
      {mode === "lead" && sel ? (
        <Text wrap="truncate" {...tint(k.c.warn)}>
          {cut(`Make ${sessionLabel(sel, state.sessions)} the lead? y/n`, width, k.ascii)}
        </Text>
      ) : null}
      {typing && sel ? (
        <Box>
          <Text wrap="truncate" {...k.quiet}>
            {mode === "message"
              ? `To ${sessionLabel(sel, state.sessions)}`
              : `New name for ${sessionLabel(sel, state.sessions)}`}
          </Text>
          <Text {...tint(k.c.entry)}>{k.ascii ? " > " : " › "}</Text>
          <TextBox
            value={draft}
            onChange={setDraft}
            onSubmit={(v) => void (mode === "message" ? send(v) : rename(v))}
            onCancel={back}
            placeholder={mode === "message" ? "what should it do?" : "a short name"}
            focus
          />
        </Box>
      ) : null}
      {toast ? (
        <Toast
          key={toast.n}
          text={toast.text}
          tone={toast.tone}
          width={width}
          onDone={() => setToast((t) => (t?.n === toast.n ? undefined : t))}
        />
      ) : (
        <Text> </Text>
      )}
      <KeyBar keys={keys} width={width} />
    </Box>
  );
}
