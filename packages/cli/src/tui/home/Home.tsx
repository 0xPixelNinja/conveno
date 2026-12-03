/**
 * The home screen: a header bar, your sessions in one table (needs-you first, workers under the
 * session that started them), the activity under it, and the detail of the selected session
 * docked on the right in wide windows (space shows it over the screen otherwise). Menus,
 * questions and the other screens open as dialogs over it.
 */
import { SESSION_NAME_PATTERN } from "@conveno/protocol";
import { Box, Text, useInput } from "ink";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Store } from "../contract.js";
import {
  boxInner,
  breakpointOf,
  Detail,
  DialogConfirm,
  DialogSelect,
  type DialogSize,
  detailWidth,
  dialogBox,
  HeaderBar,
  type HeaderCount,
  KeyBar,
  type KeyHint,
  Table,
  TitledBox,
  TOO_NARROW,
  TOO_SHORT,
  Toast,
  type ToastTone,
  useDialog,
  useKeys,
  useViewport,
} from "../kit/index.js";
import { strong, tint, useKit } from "../kit/util.js";
import { sessionLabel, shortName } from "../names.js";
import { cut, MouseScope, TextBox } from "../ui.js";
import { WorkerAccessScreen } from "./access.js";
import { AccountScreen } from "./account.js";
import { ActivityDialog } from "./activity-dialog.js";
import { ComputersScreen } from "./computers.js";
import type { HomeDeps } from "./deps.js";
import { FixScreen } from "./fix.js";
import { useStoreState } from "./hooks.js";
import { layoutHome, minHomeRows, secondLineOrder, sessionRows } from "./layout.js";
import { KEY_ITEMS, MENU_ITEMS } from "./menu.js";
import { WorkerModelsScreen } from "./models.js";
import {
  ActivityList,
  DetailBody,
  FLASH_MS,
  type Flash,
  SecondLine,
  sessionColumns,
} from "./sessions.js";
import { UninstallScreen } from "./uninstall.js";
import { clock, lastLine, needsYou, problemLine, problemsOf, reasonOf, wasDenied } from "./util.js";

type Mode = "board" | "message" | "rename";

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

export function Home({ store, deps, size, onSetup, onQuit }: HomeProps) {
  const k = useKit();
  const state = useStoreState(store);
  const view = useViewport();
  const dialog = useDialog();
  const columns = size?.columns ?? view.columns;
  const rows = size?.rows ?? view.rows;
  const breakpoint = breakpointOf(columns);
  const { actions } = store;

  const [mode, setMode] = useState<Mode>("board");
  const [selId, setSelId] = useState<string | undefined>();
  const [draft, setDraft] = useState("");
  // The session a message or a new name is for, fixed when the box opens.
  const [typingFor, setTypingFor] = useState<{ id: string; label: string } | undefined>();
  const [peek, setPeek] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone: ToastTone; n: number } | undefined>();
  const [flash, setFlash] = useState<Flash | undefined>();
  const toasts = useRef(0);

  const say = (text: string, tone: ToastTone = "ok"): void => {
    toasts.current += 1;
    setToast({ text, tone, n: toasts.current });
  };

  // A message between two sessions: an arrow on the sender's row and the recipient's, briefly.
  const message = state.lastMessage;
  useEffect(() => {
    if (!message) return;
    setFlash({ id: message.id, from: message.from, to: message.to });
    const t = setTimeout(() => setFlash((f) => (f?.id === message.id ? undefined : f)), FLASH_MS);
    return () => clearTimeout(t);
  }, [message]);

  const all = state.sessions;
  const tableRows = sessionRows(all);
  const ordered = tableRows.flatMap((r) => (r.kind === "session" ? [r.session] : []));
  const sel = ordered.find((s) => s.id === selId) ?? ordered[0];
  const selIdx = sel ? ordered.indexOf(sel) : -1;
  const problems = problemsOf(state.setup);
  const lead = all.find((s) => s.isOrchestrator);
  const typingTo = mode === "board" ? undefined : all.find((s) => s.id === typingFor?.id);
  const gone = mode !== "board" && !typingTo;

  // The session being written to went away: close the box rather than send to another one.
  useEffect(() => {
    if (!gone) return;
    setMode("board");
    toasts.current += 1;
    setToast({
      text: `${typingFor?.label ?? "That session"} is gone.`,
      tone: "warn",
      n: toasts.current,
    });
  }, [gone, typingFor]);

  /* ---------- dialogs ---------- */

  const open = (node: ReactNode, title: string, sz: DialogSize = "large"): void =>
    dialog.push(node, { title, size: sz, dismissable: false, label: "esc back" });
  const back = (): void => dialog.pop();
  // A save closes the screen and the menu under it, back to home.
  const done = (): void => dialog.clear();

  /* ---------- actions ---------- */

  const target = (): typeof sel => {
    if (!sel) say("Nobody is open yet.", "warn");
    return sel;
  };

  const startMessage = (pick: typeof sel): void => {
    if (!pick) return;
    setTypingFor({ id: pick.id, label: sessionLabel(pick, all) });
    setDraft("");
    setMode("message");
  };

  const send = async (text: string): Promise<void> => {
    const to = typingTo;
    const clean = text.trim();
    setMode("board");
    if (!to || !clean) return;
    try {
      await actions.send(to.name, clean);
      say(`Sent to ${sessionLabel(to, all)}.`);
    } catch (e) {
      say(reasonOf(e, "That did not send."), "error");
    }
  };

  const startLead = (): void => {
    const who = target();
    if (!who) return;
    const label = sessionLabel(who, all);
    if (who.isOrchestrator) {
      say(`${label} is already in charge.`, "info");
      return;
    }
    if (who.remote) {
      say("That one's on another computer. Pick one here.", "warn");
      return;
    }
    dialog.push(
      <DialogConfirm
        message={`Make ${label}${label.includes("(") ? "" : ` (${shortName(who.name)})`} the lead?`}
        detail="The lead hands out the work to the others."
        defaultNo
        onYes={() => {
          actions.setLead(who.id).then(
            () => say(`${label} is in charge now.`),
            (e: unknown) => say(reasonOf(e), "error"),
          );
        }}
      />,
      { title: "Put in charge", size: "small" },
    );
  };

  const startRename = (): void => {
    const who = target();
    if (!who) return;
    if (who.remote) {
      say("That one's on another computer. Rename it there.", "warn");
      return;
    }
    setTypingFor({ id: who.id, label: sessionLabel(who, all) });
    setDraft(shortName(who.name));
    setMode("rename");
  };

  const rename = async (value: string): Promise<void> => {
    const who = typingTo;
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
    dialog.push(
      <DialogConfirm
        message={`Remove ${who.name} from the list?`}
        detail="Its unread messages go too."
        yes="Remove"
        no="Keep"
        defaultNo
        onYes={() => {
          actions.remove(who.id).then(
            () => say(`Removed ${who.name}.`),
            (e: unknown) => say(reasonOf(e, "That did not work."), "error"),
          );
        }}
      />,
      { title: "Remove", size: "small" },
    );
  };

  const startFix = (): void => {
    if (problems.length === 0) {
      say("Everything is in order.", "info");
      return;
    }
    open(<FixScreen problems={problems} actions={actions} onBack={back} />, "Fix");
  };

  const models = (): void => {
    const room = boxInner(
      dialogBox(columns, rows, "large").width,
      dialogBox(columns, rows, "large").maxHeight,
    );
    open(
      <WorkerModelsScreen
        actions={actions}
        height={Math.max(5, room.height - 4)}
        onBack={back}
        onSaved={(text) => {
          done();
          say(text);
        }}
        onFailed={(e) => {
          done();
          say(reasonOf(e, "That did not save."), "error");
        }}
      />,
      "Worker models",
    );
  };

  const pick = (id: string): void => {
    if (id === "send") startMessage(target());
    else if (id === "peek") setPeek((p) => !p);
    else if (id === "activity") openActivity();
    else if (id === "lead") startLead();
    else if (id === "rename") startRename();
    else if (id === "remove") startRemove();
    else if (id === "fix") startFix();
    else if (id === "menu") openMenu();
    else if (id === "keys") openKeys();
    else if (id === "setup") onSetup();
    else if (id === "computers")
      open(<ComputersScreen store={store} deps={deps} onBack={back} />, "Other computers");
    else if (id === "account")
      open(<AccountScreen store={store} deps={deps} onBack={back} />, "Account", "medium");
    else if (id === "workers")
      open(
        <WorkerAccessScreen
          actions={actions}
          onBack={back}
          onSaved={(c) => {
            done();
            say(`Workers now get ${c.access} access.`);
          }}
          onFailed={(e) => {
            done();
            say(reasonOf(e, "That did not save."), "error");
          }}
        />,
        "Worker access",
      );
    else if (id === "models") models();
    else if (id === "uninstall")
      open(
        <UninstallScreen
          deps={deps}
          beforeRun={() => store.close()}
          onBack={back}
          onFinish={(farewell) => onQuit(farewell)}
        />,
        "Uninstall Conveno",
      );
    else if (id === "quit") onQuit();
  };

  // A screen opens over the menu, so Esc in it comes back to the menu. Anything else closes it.
  const SCREENS = new Set(["workers", "models", "computers", "account", "uninstall"]);
  const fromMenu = (id: string): void => {
    if (!SCREENS.has(id)) dialog.pop();
    pick(id);
  };

  function openMenu(): void {
    dialog.push(
      <DialogSelect
        items={MENU_ITEMS.map((m) => ({
          id: m.id,
          label: m.label,
          ...(m.hint ? { hint: m.hint } : {}),
        }))}
        onSelect={fromMenu}
        closeOnSelect={false}
        placeholder="Type to narrow the list"
      />,
      { title: "What would you like to do?", size: "medium" },
    );
  }

  function openActivity(): void {
    dialog.push(<ActivityDialog store={store} />, { title: "Activity", size: "large" });
  }

  function openKeys(): void {
    dialog.push(<DialogSelect items={KEY_ITEMS} filter={false} onSelect={pick} />, {
      title: "All the keys",
      size: "medium",
    });
  }

  /* ---------- keys ---------- */

  const move = (to: number): void => {
    const next = ordered[Math.max(0, Math.min(ordered.length - 1, to))];
    if (next) setSelId(next.id);
  };

  useInput((input, key) => {
    if (key.ctrl && input === "c") {
      // A box with text in it clears that first.
      if (mode !== "board" && draft !== "") return;
      onQuit();
    }
  });

  useKeys(
    (input, key) => {
      if (key.ctrl && input === "p") return openMenu();
      if (key.ctrl) return;
      if (key.escape) return setPeek(false);
      if (key.upArrow) return move(selIdx - 1);
      if (key.downArrow) return move(selIdx + 1);
      if (key.return || input === "m") return startMessage(target());
      if (input === " ") return setPeek((p) => !p);
      if (input === "a") return openActivity();
      if (input === "l") return startLead();
      if (input === "r") return startRename();
      if (input === "x") return startRemove();
      if (input === "f") return startFix();
      if (input === "/") return openMenu();
      if (input === "?") return openKeys();
      if (input === "q") return onQuit();
    },
    { isActive: mode === "board" },
  );

  /* ---------- layout ---------- */

  if (breakpoint === "tiny" || rows < minHomeRows(breakpoint)) {
    return (
      <Box width={columns}>
        <Text wrap="truncate" {...k.ink}>
          {cut(breakpoint === "tiny" ? TOO_NARROW : TOO_SHORT, columns, k.ascii)}
        </Text>
      </Box>
    );
  }

  const width = columns - 2;
  const heads = breakpoint !== "narrow";
  const empty = all.length === 0;
  // Each session's quiet second line: its latest message, or its status text.
  const line2 = new Map<string, string>();
  for (const s of ordered) {
    const t = lastLine(s, state.activity, all, { ascii: k.ascii });
    if (t) line2.set(s.id, t);
  }
  const lay = layoutHome(
    width,
    rows,
    breakpoint,
    empty ? 2 : tableRows.length + (heads ? 1 : 0),
    line2.size,
  );
  const twoLines = secondLineOrder(tableRows, sel?.id, (s) => line2.has(s.id), lay.lines2);
  const showActivity = lay.activityH > 0;
  const sessIn = boxInner(lay.mainW, lay.sessionsH, lay.boxed);
  const actIn = boxInner(lay.mainW, lay.activityH, lay.boxed);
  const typing = mode !== "board";

  const need = all.filter(needsYou).length;
  const denied = all.filter(wasDenied).length;
  const remote = all.filter((s) => s.remote).length;
  const counts: HeaderCount[] = [
    { text: `${all.length} open`, tone: "ink" },
    { text: `${need} need you`, tone: need > 0 ? "warn" : "quiet" },
    ...(denied > 0 ? [{ text: `${denied} denied`, tone: "error" as const }] : []),
    ...(remote > 0 ? [{ text: `${remote} on other computers` }] : []),
  ];
  const relay = state.relay?.state;
  const middle =
    state.connection === "daemon-down"
      ? "reconnecting…"
      : state.connection === "connecting"
        ? "connecting…"
        : state.connection === "error"
          ? "can't reach Conveno"
          : relay === "connected"
            ? "running · other computers connected"
            : relay === "connecting" || relay === "disconnected"
              ? "running · reaching other computers…"
              : "running";

  const docked = lay.detail === "docked";
  const keys: KeyHint[] = typing
    ? [
        { k: "enter", label: mode === "message" ? "send" : "save", send: "\r" },
        { k: "esc", label: "cancel", send: "\x1b" },
      ]
    : empty
      ? [
          { k: "a", label: "activity", send: "a", priority: 4 },
          { k: "/", label: "menu", send: "/", priority: 5 },
          { k: "?", label: "keys", send: "?" },
          { k: "q", label: "quit", send: "q", priority: 1 },
        ]
      : [
          { k: "↑↓", label: "move", priority: 6 },
          { k: "enter", label: "message", send: "\r", priority: 9 },
          { k: "a", label: "activity", send: "a", priority: showActivity ? 5 : 7 },
          ...(docked
            ? []
            : peek
              ? [{ k: "esc", label: "close", send: "\x1b", priority: 8 }]
              : [{ k: "space", label: "peek", send: " ", priority: 7 }]),
          { k: "l", label: "lead", send: "l", priority: 4 },
          { k: "r", label: "rename", send: "r", priority: 3 },
          { k: "x", label: "remove", send: "x", priority: 2 },
          ...(problems.length > 0 ? [{ k: "f", label: "fix", send: "f", priority: 8 }] : []),
          { k: "/", label: "menu", send: "/", priority: 10 },
          { k: "?", label: "keys", send: "?" },
          { k: "q", label: "quit", send: "q", priority: 1 },
        ];

  const selRow = sel
    ? tableRows.findIndex((r) => r.kind === "session" && r.session.id === sel.id)
    : -1;
  const sessions = empty ? (
    <Box flexDirection="column">
      <Text wrap="truncate" {...strong(k)} {...k.ink}>
        {cut("No AI tools open yet.", sessIn.width, k.ascii)}
      </Text>
      <Text wrap="truncate" {...k.quiet}>
        {cut("Open any connected tool and it shows up here.", sessIn.width, k.ascii)}
      </Text>
    </Box>
  ) : (
    <Table
      columns={sessionColumns({ ascii: k.ascii, compact: width < 80, flash, rows: tableRows })}
      rows={tableRows}
      width={sessIn.width}
      height={sessIn.height}
      selected={selRow}
      heads={heads}
      keyOf={(r) => r.key}
      heading={(r) => (r.kind === "head" ? r.text : undefined)}
      second={(r) => {
        const text = r.kind === "session" ? line2.get(r.session.id) : undefined;
        if (r.kind !== "session" || !text || !twoLines.has(r.session.id)) return undefined;
        return <SecondLine row={r} text={text} width={sessIn.width} compact={width < 80} />;
      }}
      onSelect={(i) => {
        const r = tableRows[i];
        if (r?.kind === "session") setSelId(r.session.id);
      }}
      onActivate={(i) => {
        const r = tableRows[i];
        if (r?.kind === "session") {
          setSelId(r.session.id);
          startMessage(r.session);
        }
      }}
      isActive={mode === "board"}
    />
  );

  // The status line: the message box, a toast, the problem, or a hint.
  let status: ReactNode = <Text> </Text>;
  if (typing && typingTo) {
    status = (
      <Box width={width}>
        <Text wrap="truncate" {...k.quiet}>
          {mode === "message"
            ? `To ${sessionLabel(typingTo, all)}`
            : `New name for ${sessionLabel(typingTo, all)}`}
        </Text>
        <Text {...tint(k.c.entry)}>{k.ascii ? " > " : " › "}</Text>
        <TextBox
          value={draft}
          onChange={setDraft}
          onSubmit={(v) => void (mode === "message" ? send(v) : rename(v))}
          onCancel={() => setMode("board")}
          placeholder={mode === "message" ? "what should it do?" : "a short name"}
          focus
        />
      </Box>
    );
  } else if (toast) {
    status = (
      <Toast
        key={toast.n}
        text={toast.text}
        tone={toast.tone}
        width={width}
        onDone={() => setToast((t) => (t?.n === toast.n ? undefined : t))}
      />
    );
  } else if (problems.length > 0) {
    status = (
      <Text wrap="truncate" {...tint(k.c.warn)}>
        {cut(`${k.ascii ? "!" : "▲"} ${problemLine(problems)}`, width, k.ascii)}
      </Text>
    );
  } else if (!lead && !empty) {
    status = (
      <Text wrap="truncate" {...k.quiet}>
        {cut("No one's in charge. Press l to pick one.", width, k.ascii)}
      </Text>
    );
  } else if (!showActivity && state.activity.length > 0) {
    // No room for the Activity box: its newest line shows here, and `a` opens the rest.
    const e = state.activity[state.activity.length - 1];
    if (e) {
      status = (
        <Text wrap="truncate" {...k.quiet}>
          {cut(`${clock(e.at)}  ${e.text}`, width, k.ascii)}
        </Text>
      );
    }
  }

  const bodyH = lay.sessionsH + lay.activityH;
  const detailTitle = sel ? sessionLabel(sel, all) : "Details";
  const detail = (w: number, h: number): ReactNode =>
    sel ? (
      <DetailBody session={sel} all={all} activity={state.activity} width={boxInner(w, h).width} />
    ) : null;

  let overlay: ReactNode = null;
  // Over the right side the key bar still shows; over the whole window nothing does.
  let covered: "none" | "body" | "all" = "none";
  if (peek && sel && !docked) {
    covered = lay.detail === "overlay" ? "body" : "all";
    if (lay.detail === "overlay") {
      const w = detailWidth(width, "overlay");
      const h = Math.max(8, Math.min(lay.sessionsH - 2, bodyH - 2, 24));
      overlay = (
        <Detail
          mode="overlay"
          width={w}
          height={h}
          top={2}
          left={width - w - 1}
          title={detailTitle}
        >
          {detail(w, h)}
        </Detail>
      );
    } else {
      overlay = (
        <Detail mode="screen" width={columns} height={rows} top={0} left={0} title={detailTitle}>
          {detail(columns, rows)}
        </Detail>
      );
    }
  }

  return (
    <Box width={columns} height={rows} flexDirection="column" paddingX={1}>
      <MouseScope value={covered === "none"}>
        <HeaderBar width={width} middle={middle} counts={counts} />
        <Box height={bodyH} width={width}>
          <Box flexDirection="column" width={lay.mainW} flexShrink={0}>
            <TitledBox
              width={lay.mainW}
              height={lay.sessionsH}
              title="Sessions"
              label={empty ? "" : `↑↓ ${all.length}`}
              focused
              boxed={lay.boxed}
            >
              {sessions}
            </TitledBox>
            {showActivity ? (
              <TitledBox
                width={lay.mainW}
                height={lay.activityH}
                title="Activity"
                boxed={lay.boxed}
              >
                <ActivityList
                  entries={state.activity}
                  width={actIn.width}
                  height={actIn.height}
                  isActive={mode === "board"}
                />
              </TitledBox>
            ) : null}
          </Box>
          {docked ? (
            <Box marginLeft={1} flexShrink={0}>
              <Detail
                mode="docked"
                width={lay.detailW}
                height={bodyH}
                title={detailTitle}
                label="enter message"
              >
                {sel ? (
                  detail(lay.detailW, bodyH)
                ) : (
                  <Text {...k.quiet}>Pick a session to see it here.</Text>
                )}
              </Detail>
            </Box>
          ) : null}
        </Box>
        {status}
      </MouseScope>
      <MouseScope value={covered !== "all"}>
        <KeyBar keys={keys} width={width} />
      </MouseScope>
      {overlay}
    </Box>
  );
}
