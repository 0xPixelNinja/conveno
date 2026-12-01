/** The app shell: top bar, tabs, one screen, key bar, and the palette and help overlays. */
import { Box, Text, useApp, useInput, useStdin, useWindowSize } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  type AppState,
  type Command,
  type KeyHint,
  type Layout,
  layoutFor,
  SCREENS,
  type ScreenId,
  type Store,
} from "./contract.js";
import { MouseHub, MouseParser } from "./mouse.js";
import { Help, Palette } from "./palette.js";
import { SCREEN_COMPONENTS } from "./screens/index.js";
import {
  Band,
  Clickable,
  DraftProvider,
  Ell,
  MouseProvider,
  MouseScope,
  plain,
  ThemeProvider,
  type UiTheme,
  useTheme,
} from "./ui.js";

type Overlay = "none" | "palette" | "help";
interface Toast {
  id: number;
  text: string;
  level: "ok" | "warn" | "error";
  ms: number;
}

const TOAST_MS = 3_000;
const MIN_COLUMNS = 60;

/** Questions and permission requests that wait for the owner, plus messages nobody has read. */
export const needYou = (s: AppState): number =>
  s.tickets.filter((t) => t.status === "open").length + s.unread;

const SCREEN_LINE: Record<ScreenId, (s: AppState) => string> = {
  sessions: (s) => {
    const total = s.sessions.length;
    if (total === 0) return "No sessions yet";
    const live = s.sessions.filter((x) => x.status !== "offline").length;
    return `${total} ${total === 1 ? "session" : "sessions"} · ${live} running`;
  },
  you: () => "Questions and messages for you",
  new: () => "Start something new",
  devices: () => "Your machines",
  setup: () => "Get your tools ready",
};

function TopBar({
  state,
  screen,
  width,
  onYou,
}: {
  state: AppState;
  screen: ScreenId;
  width: number;
  onYou(): void;
}) {
  const { c, ascii } = useTheme();
  const need = needYou(state);
  const dot = ascii ? "*" : "●";
  const right = need > 0 ? `${dot} ${need} need you` : "";
  let line = SCREEN_LINE[screen](state);
  let lineColor = c.quiet;
  if (state.connection === "connecting") line = "Connecting…";
  else if (state.connection === "daemon-down") {
    line = "Can't reach the background service. Trying again…";
    lineColor = c.warn;
  } else if (state.connection === "error") {
    line = state.connectionDetail ?? "Something went wrong.";
    lineColor = c.error;
  }
  if (ascii) line = line.replace(/·/g, "-");
  const inner = width - 2;
  const brand = 11; // "c● conveno" and a space
  const room = Math.max(0, inner - brand - (right ? right.length + 2 : 0));
  return (
    <Band width={width}>
      <Text bold {...(c.ink ? { color: c.ink } : {})}>
        c
      </Text>
      <Text {...(c.entry ? { color: c.entry } : {})}>{dot}</Text>
      <Text bold {...(c.ink ? { color: c.ink } : {})}>
        {" "}
        conveno
      </Text>
      <Text> </Text>
      <Box width={room} flexShrink={0}>
        <Ell width={room} color={lineColor}>
          {line}
        </Ell>
      </Box>
      <Box flexGrow={1} />
      {right ? (
        <Clickable onClick={onYou}>
          <Text bold {...(c.stamp ? { color: c.stamp } : {})}>
            {right}
          </Text>
        </Clickable>
      ) : null}
    </Band>
  );
}

/** The tab row, and under it the rule with the active tab underlined in the entry colour. */
function Tabs({
  screen,
  layout,
  youCount,
  width,
  onGo,
}: {
  screen: ScreenId;
  layout: Layout;
  youCount: number;
  width: number;
  onGo(to: ScreenId): void;
}) {
  const { c, ascii } = useTheme();
  const narrow = layout === "narrow";
  const labels = SCREENS.map((s) => {
    const on = s.id === screen;
    const extra = s.id === "you" && youCount > 0 ? ` (${youCount})` : "";
    return { id: s.id, on, text: narrow && !on ? s.key : `${s.key} ${s.title}${extra}` };
  });
  const gap = 2;
  let at = 1; // the row has one column of padding
  let from = 0;
  let to = 0;
  for (const l of labels) {
    if (l.on) {
      from = at;
      to = at + l.text.length;
    }
    at += l.text.length + gap;
  }
  const thin = ascii ? "-" : "─";
  const heavy = ascii ? "=" : "━";
  const ruleColor = c.rule ? { color: c.rule } : { dimColor: true };
  return (
    <>
      <Box width={width} height={1} paddingX={1} gap={gap}>
        {labels.map((l) => (
          <Clickable key={l.id} onClick={() => onGo(l.id)}>
            <Text
              {...(l.on ? { bold: true } : {})}
              {...(l.on ? (c.ink ? { color: c.ink } : {}) : c.quiet ? { color: c.quiet } : {})}
            >
              {l.text}
            </Text>
          </Clickable>
        ))}
      </Box>
      <Text>
        <Text {...ruleColor}>{thin.repeat(from)}</Text>
        <Text {...(c.entry ? { color: c.entry } : {})}>{heavy.repeat(to - from)}</Text>
        <Text {...ruleColor}>{thin.repeat(Math.max(0, width - to))}</Text>
      </Text>
    </>
  );
}

/** The bytes a key hint stands for, or undefined when it is not one single key. */
export function keySequence(key: string): string | undefined {
  const named: Record<string, string> = {
    "⏎": "\r",
    Enter: "\r",
    Esc: "\x1b",
    Tab: "\t",
    Space: " ",
    "↑": "\x1b[A",
    "↓": "\x1b[B",
    "→": "\x1b[C",
    "←": "\x1b[D",
    PgUp: "\x1b[5~",
    PgDn: "\x1b[6~",
  };
  const n = named[key];
  if (n) return n;
  const ctrl = /^Ctrl\+([A-Za-z])$/.exec(key);
  if (ctrl) return String.fromCharCode((ctrl[1] as string).toUpperCase().charCodeAt(0) - 64);
  return [...key].length === 1 ? key : undefined;
}

function KeyBar({
  keys,
  toast,
  width,
  onKey,
  onHelp,
  onDismiss,
}: {
  keys: KeyHint[];
  toast?: Toast;
  width: number;
  onKey(seq: string): void;
  onHelp(): void;
  onDismiss(): void;
}) {
  const { c, ascii } = useTheme();
  const inner = width - 2;
  if (toast) {
    const color = toast.level === "ok" ? c.ok : toast.level === "warn" ? c.warn : c.error;
    const mark = toast.level === "ok" ? "" : toast.level === "warn" ? "! " : "x ";
    return (
      <Band width={width}>
        <Clickable onClick={onDismiss}>
          <Ell width={inner} color={color}>
            {mark + toast.text}
          </Ell>
        </Clickable>
      </Band>
    );
  }
  // As many keys as fit, then "? all keys" always.
  const all: KeyHint = { key: "?", label: "all keys" };
  const shown: KeyHint[] = [];
  let used = all.key.length + 1 + all.label.length;
  for (const k0 of keys) {
    const k = { key: plain(k0.key, ascii), label: plain(k0.label, ascii), raw: k0.key };
    const w = k.key.length + 1 + k.label.length + 2;
    if (used + w > inner) break;
    used += w;
    shown.push(k);
  }
  return (
    <Band width={width}>
      {[...shown, all].map((k, i) => {
        const seq = k === all ? undefined : keySequence((k as { raw?: string }).raw ?? k.key);
        return (
          <Clickable
            key={`${k.key}-${k.label}`}
            isActive={k === all || seq !== undefined}
            onClick={() => (k === all ? onHelp() : seq && onKey(seq))}
          >
            <Text wrap="truncate">
              {i > 0 ? "  " : ""}
              <Text bold {...(c.ink ? { color: c.ink } : {})}>
                {k.key}
              </Text>
              <Text {...(c.quiet ? { color: c.quiet } : {})}>{` ${k.label}`}</Text>
            </Text>
          </Clickable>
        );
      })}
    </Band>
  );
}

export interface AppProps {
  store: Store;
  theme?: UiTheme;
  /** Called when the app wants to end. */
  onQuit?: () => void;
  /** Fixed size for tests; otherwise the terminal's. */
  size?: { columns: number; rows: number };
  /** The mouse hub fed by the stream in front of Ink. Without it the app makes its own. */
  mouse?: MouseHub;
}

export function App({ store, theme, onQuit, size, mouse }: AppProps) {
  return (
    <ThemeProvider {...(theme ? { theme } : {})}>
      <Shell store={store} onQuit={onQuit} size={size} mouse={mouse} />
    </ThemeProvider>
  );
}

function Shell({
  store,
  onQuit,
  size,
  mouse,
}: {
  store: Store;
  onQuit: (() => void) | undefined;
  size: { columns: number; rows: number } | undefined;
  mouse: MouseHub | undefined;
}) {
  const { exit } = useApp();
  const { stdin } = useStdin();
  const stdinRef = useRef(stdin);
  stdinRef.current = stdin;
  // Without a hub from outside (tests), read mouse reports from the same stream Ink reads.
  const [hub] = useState(
    () =>
      mouse ??
      new MouseHub({
        inject: (k) => (stdinRef.current as unknown as { write?: (d: string) => void }).write?.(k),
      }),
  );
  useEffect(() => {
    if (mouse) return;
    const parser = new MouseParser();
    const onData = (chunk: string | Buffer): void => {
      for (const e of parser.push(String(chunk)).events) hub.dispatch(e);
    };
    stdin.on("data", onData);
    return () => {
      stdin.removeListener("data", onData);
    };
  }, [mouse, hub, stdin]);
  const win = useWindowSize();
  const columns = size?.columns ?? win.columns;
  const rows = size?.rows ?? win.rows;
  const layout = layoutFor(columns);
  const state = useSyncExternalStore(store.subscribe, store.getState);

  const [screen, setScreen] = useState<ScreenId>("sessions");
  const screenRef = useRef<ScreenId>("sessions");
  const movedRef = useRef(false);
  const [focus, setFocus] = useState<string | undefined>();
  const [overlay, setOverlay] = useState<Overlay>("none");
  const typingRef = useRef(false);
  const overlayRef = useRef<Overlay>("none");
  const [keys, setKeysState] = useState<KeyHint[]>([]);
  const [toast, setToast] = useState<Toast | undefined>();
  const [, bump] = useState(0);
  const screenCommands = useRef<Command[]>([]);
  const commandSig = useRef("");
  const toastId = useRef(0);
  const claimedRef = useRef<ReadonlySet<string>>(new Set());
  const draftCleared = useRef(false);
  const askedSetup = useRef(false);

  overlayRef.current = overlay;
  const setTyping = useCallback((v: boolean) => {
    typingRef.current = v;
  }, []);
  const claimKeys = useCallback((keys: string[]) => {
    claimedRef.current = new Set(keys);
  }, []);

  const quit = useCallback(() => {
    onQuit?.();
    exit();
  }, [exit, onQuit]);

  const go = useCallback((to: ScreenId, f?: string) => {
    movedRef.current = true;
    setFocus(f);
    setOverlay("none");
    // Same screen: keep its keys and commands, which it set once when it opened.
    if (to === screenRef.current) return;
    screenRef.current = to;
    setScreen(to);
    setKeysState([]);
    screenCommands.current = [];
    commandSig.current = "";
    typingRef.current = false;
    claimedRef.current = new Set();
  }, []);

  const setKeys = useCallback((next: KeyHint[]) => {
    setKeysState((cur) =>
      cur.length === next.length &&
      cur.every((k, i) => k.key === next[i]?.key && k.label === next[i]?.label)
        ? cur
        : next,
    );
  }, []);

  const setCommands = useCallback((cmds: Command[]) => {
    screenCommands.current = cmds;
    const sig = cmds.map((c) => `${c.id}|${c.label}|${c.key ?? ""}`).join("\n");
    if (sig !== commandSig.current) {
      commandSig.current = sig;
      bump((n) => n + 1);
    }
  }, []);

  const showToast = useCallback(
    (text: string, level: "ok" | "warn" | "error" = "ok", ms = TOAST_MS) => {
      toastId.current += 1;
      setToast({ id: toastId.current, text, level, ms });
    },
    [],
  );

  // The first time the mouse is on, say how to select text.
  useEffect(() => {
    if (!hub.showHint) return;
    // Shown once ever, so leave it up long enough to read.
    showToast("Mouse is on. Hold Shift to select text.", "ok", 10_000);
    hub.hintShown();
  }, [hub, showToast]);

  // A click that lands on nothing closes an overlay.
  useEffect(
    () =>
      hub.onUnhandled(() => {
        if (overlayRef.current !== "none") setOverlay("none");
      }),
    [hub],
  );

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(
      () => setToast((cur) => (cur?.id === toast.id ? undefined : cur)),
      toast.ms,
    );
    return () => clearTimeout(t);
  }, [toast]);

  // First run: nothing is set up yet, so start on Setup.
  useEffect(() => {
    if (askedSetup.current || !state.setup) return;
    askedSetup.current = true;
    // Only on the first screen: never pull someone away from where they went.
    if (movedRef.current) return;
    const usable = state.setup.clis.some(
      (c) => c.status === "ready" || c.status === "needs-update",
    );
    if (!usable && state.setup.clis.length > 0) go("setup");
  }, [state.setup, go]);

  const youCount = needYou(state);
  const draftCtx = useMemo(
    () => ({
      cleared: () => {
        draftCleared.current = true;
      },
    }),
    [],
  );

  const globalCommands = useMemo<Command[]>(
    () => [
      ...SCREENS.map((s) => ({
        id: `go-${s.id}`,
        label: `Go to ${s.title}`,
        key: s.key,
        rank: 90,
        run: () => go(s.id),
      })),
      { id: "help", label: "Show all keys", key: "?", rank: 95, run: () => setOverlay("help") },
      {
        id: "account",
        label: "Open my account page",
        rank: 96,
        run: () =>
          store.actions
            .openAccountPage()
            .catch(() => showToast("Couldn't open the browser.", "warn")),
      },
      { id: "quit", label: "Quit (sessions keep running)", key: "q", rank: 99, run: quit },
    ],
    [go, quit, showToast, store],
  );
  // `bump` re-renders when the screen's commands change, so this reads the fresh ref.
  const commands = [
    ...screenCommands.current.map((c) => ({ ...c, rank: c.rank ?? 10 })),
    ...globalCommands,
  ];

  useInput((input, key) => {
    // Read before anything re-renders: the key that closes an overlay must not reopen it.
    const overlayAtKey = overlayRef.current;
    // Run after every other handler has seen the key: a screen's text box marks itself as typing
    // in its own handler, and the global keys must then stay out of the way.
    queueMicrotask(() => {
      if (key.ctrl && input === "c") {
        // A text box with unsent text clears it on the first Ctrl+C.
        if (draftCleared.current) {
          draftCleared.current = false;
          return showToast("Press Ctrl+C again to quit", "warn");
        }
        return quit();
      }
      if (overlayAtKey !== "none" || overlayRef.current !== "none") return;
      if (key.ctrl && input === "k") return setOverlay("palette");
      if (typingRef.current) return;
      if (claimedRef.current.has(input)) return;
      if (layout === "tiny") {
        if (input === "q") quit();
        return;
      }
      const hit = SCREENS.find((s) => s.key === input);
      if (hit) return go(hit.id);
      if (input === "/") return setOverlay("palette");
      if (input === "?") return setOverlay("help");
      if (input === "q") return quit();
      if (key.escape) setToast(undefined);
    });
  });

  if (layout === "tiny") {
    return (
      <Box width={columns} height={rows} flexDirection="column" paddingX={1}>
        <Text bold>Make the window a bit wider</Text>
        <Text dimColor>Conveno needs at least {MIN_COLUMNS} columns.</Text>
      </Box>
    );
  }

  const Screen = SCREEN_COMPONENTS[screen];
  // Top bar, tabs, rule above; key bar below.
  const bodyRows = Math.max(3, rows - 4);
  // One column of left padding, so the side panel can run to the right edge.
  const inner = columns - 1;
  const overlayWidth = Math.min(inner - 2, 72);
  return (
    <MouseProvider value={hub}>
      <DraftProvider value={draftCtx}>
        <Box width={columns} height={rows} flexDirection="column">
          <TopBar state={state} screen={screen} width={columns} onYou={() => go("you")} />
          <Tabs screen={screen} layout={layout} youCount={youCount} width={columns} onGo={go} />
          <Box
            height={bodyRows}
            width={columns}
            paddingLeft={1}
            flexDirection="column"
            overflow="hidden"
          >
            {overlay !== "none" ? (
              <Box
                height={bodyRows}
                width={inner}
                justifyContent="center"
                alignItems="flex-start"
                paddingTop={1}
              >
                {overlay === "palette" ? (
                  <Palette
                    commands={commands}
                    width={overlayWidth}
                    height={bodyRows}
                    onClose={() => setOverlay("none")}
                  />
                ) : (
                  <Help
                    screenTitle={SCREENS.find((s) => s.id === screen)?.title ?? ""}
                    screenKeys={keys}
                    width={overlayWidth}
                    onClose={() => setOverlay("none")}
                  />
                )}
              </Box>
            ) : null}
            <Box
              display={overlay === "none" ? "flex" : "none"}
              flexDirection="column"
              height={bodyRows}
            >
              <MouseScope active={overlay === "none"}>
                <Screen
                  key={screen}
                  state={state}
                  actions={store.actions}
                  layout={layout}
                  rows={bodyRows}
                  columns={inner}
                  active={overlay === "none"}
                  focus={focus}
                  setKeys={setKeys}
                  setCommands={setCommands}
                  go={go}
                  toast={showToast}
                  setTyping={setTyping}
                  claimKeys={claimKeys}
                />
              </MouseScope>
            </Box>
          </Box>
          <KeyBar
            keys={keys}
            {...(toast ? { toast } : {})}
            width={columns}
            onKey={(seq) => hub.press(seq)}
            onHelp={() => setOverlay("help")}
            onDismiss={() => setToast(undefined)}
          />
        </Box>
      </DraftProvider>
    </MouseProvider>
  );
}
