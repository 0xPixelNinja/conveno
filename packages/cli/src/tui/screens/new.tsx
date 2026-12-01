/** Screen 2: Start a new worker. */
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { Box, Text, useInput } from "ink";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CliCheck, ScreenProps } from "../contract.js";
import { Card, Ell, Label, Pane, paneInner, splitWidths, TextBox, useTheme } from "../ui.js";
import { Hit, Spinner, useMarks, useTick } from "./kit.js";

/* ---------- pure helpers (tested) ---------- */

/** `~/code/api` to an absolute path. */
export function expandPath(input: string, home: string, cwd: string): string {
  if (input === "~") return home;
  if (input.startsWith("~/")) return join(home, input.slice(2));
  return resolve(cwd, input);
}

/** An absolute path with `~` for the home folder. */
export function shortPath(abs: string, home: string): string {
  if (abs === home) return "~";
  return abs.startsWith(`${home}/`) ? `~/${abs.slice(home.length + 1)}` : abs;
}

/** Longest shared start of some strings. */
function commonStart(words: string[]): string {
  let out = words[0] ?? "";
  for (const w of words) while (!w.startsWith(out)) out = out.slice(0, -1);
  return out;
}

/** Tab completion for a folder: extends what is typed, or adds `/` when one folder fits. */
export function completeDir(input: string, home: string, cwd: string): string {
  const slash = input.lastIndexOf("/");
  const parentTyped = slash >= 0 ? input.slice(0, slash + 1) : "";
  const prefix = slash >= 0 ? input.slice(slash + 1) : input;
  const parentAbs = expandPath(parentTyped === "" ? "." : parentTyped, home, cwd);
  let names: string[];
  try {
    names = readdirSync(parentAbs, { withFileTypes: true })
      .filter(
        (d) =>
          d.isDirectory() &&
          d.name.startsWith(prefix) &&
          (prefix.startsWith(".") || !d.name.startsWith(".")),
      )
      .map((d) => d.name)
      .sort();
  } catch {
    return input;
  }
  if (names.length === 0) return input;
  if (names.length === 1) return `${parentTyped}${names[0]}/`;
  const common = commonStart(names);
  return common.length > prefix.length ? `${parentTyped}${common}` : input;
}

/** `<cli>-<folder>`, safe for a session name. */
export function suggestName(cli: string, folder: string): string {
  const raw = basename(folder.replace(/\/+$/, ""));
  const base = raw === "~" ? "home" : raw || "home";
  const clean = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean ? `${cli}-${clean}` : cli;
}

const quote = (s: string): string =>
  /^[\w@%+=:,./~-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`;

/** The `conveno spawn …` line that does the same. */
export function spawnCommand(p: {
  cli: string;
  folder: string;
  window: boolean;
  name: string;
  task: string;
}): string[] {
  const parts = ["conveno", "spawn", p.cli, "--cwd", quote(p.folder)];
  if (p.name) parts.push("--name", quote(p.name));
  if (p.window) parts.push("--window");
  if (p.task.trim()) parts.push("--task", quote(p.task.trim().replace(/\s*\n\s*/g, " ")));
  return [parts.join(" ")];
}

type Field = "cli" | "folder" | "name" | "task" | "window";
const ORDER: Field[] = ["cli", "folder", "name", "task", "window"];
const TEXT_FIELDS: Field[] = ["folder", "name", "task"];

type Step = { text: string };

export default function NewScreen(props: ScreenProps) {
  const { state, actions, layout, columns, active, setKeys, setCommands, go, toast, setTyping } =
    props;
  const { c } = useTheme();
  const m = useMarks();
  const home = homedir();
  const cwd = process.cwd();

  const installed = useMemo(
    () => (state.setup?.clis ?? []).filter((x) => x.status !== "not-installed"),
    [state.setup],
  );
  const [field, setField] = useState<Field>("cli");
  const [cliIx, setCliIx] = useState(0);
  const [folder, setFolder] = useState(shortPath(cwd, home));
  const [folderKey, setFolderKey] = useState(0);
  const [name, setName] = useState("");
  const [task, setTask] = useState("");
  const [inWindow, setInWindow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const asked = useRef(false);

  const cli: CliCheck | undefined = installed[Math.min(cliIx, installed.length - 1)];
  const suggested = cli ? suggestName(cli.cli, folder) : "";
  const finalName = name.trim() || suggested;
  const typing = TEXT_FIELDS.includes(field);
  const tick = useTick(busy);

  useEffect(() => {
    if (!asked.current && !state.setup) {
      asked.current = true;
      void actions.refreshSetup().catch(() => undefined);
    }
  }, [state.setup, actions]);

  useEffect(() => {
    setTyping(typing && active);
    return () => setTyping(false);
  }, [typing, active, setTyping]);

  useEffect(() => {
    setKeys([
      { key: "Tab", label: "next" },
      { key: "Space", label: "tick" },
      { key: m.enter, label: "start" },
      { key: "Esc", label: "cancel" },
    ]);
  }, [setKeys, m.enter]);

  const start = useCallback(async () => {
    if (busy) return;
    if (!cli) return setError("No CLI found yet. Set one up on screen 4.");
    setError(undefined);
    setBusy(true);
    try {
      const res = await actions.spawn({
        cli: cli.cli,
        cwd: expandPath(folder, home, cwd),
        window: inWindow,
        name: finalName,
        prompt: task.trim(),
      });
      toast(`Started ${finalName}`, "ok");
      if (res.sessionId) go("sessions", res.sessionId);
      else go("sessions");
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : "It did not start.");
    }
  }, [busy, cli, task, actions, folder, home, cwd, finalName, inWindow, toast, go]);

  useEffect(() => {
    setCommands([
      { id: "new.start", label: "Start this worker", key: "⏎", rank: 5, run: () => void start() },
    ]);
  }, [setCommands, start]);

  const move = (d: 1 | -1) => {
    const i = ORDER.indexOf(field);
    const next = ORDER[(i + d + ORDER.length) % ORDER.length];
    if (next) setField(next);
  };

  // Form keys. Text boxes handle their own typing; this handles moving around.
  useInput(
    (input, key) => {
      if (busy) return;
      if (key.escape) return go("sessions");
      if (key.tab) {
        if (field === "folder" && !key.shift) {
          const next = completeDir(folder, home, cwd);
          if (next !== folder) {
            setFolder(next);
            setFolderKey((k) => k + 1);
          }
          return;
        }
        return move(key.shift ? -1 : 1);
      }
      if (field === "cli") {
        if (key.upArrow) return setCliIx(Math.max(0, cliIx - 1));
        if (key.downArrow) return setCliIx(Math.min(installed.length - 1, cliIx + 1));
        if (key.return) return move(1);
        return;
      }
      if (field === "window") {
        if (input === " ") return setInWindow(!inWindow);
        if (key.upArrow) return move(-1);
        if (key.return) return void start();
        return;
      }
      if (key.upArrow) return move(-1);
      if (key.downArrow) return move(1);
    },
    { isActive: active },
  );

  const wide = layout === "wide";
  const split = splitWidths(columns, wide, { panelW: 46, maxMain: 100 });
  const sideW = paneInner(split.panelW);
  const mainW = wide ? split.mainW - 2 : Math.min(columns, 100);
  // Text boxes get a field of their own: a surface-coloured strip, up to 72 columns.
  const fieldW = Math.max(20, Math.min(72, mainW - 4));
  const focusField = (f: Field) => {
    if (!busy) setField(f);
  };
  const field_ = (f: Field, node: ReactNode) => (
    <Hit
      onClick={() => focusField(f)}
      marginLeft={2}
      width={fieldW}
      paddingX={1}
      {...(c.surface ? { backgroundColor: c.surface } : {})}
    >
      {node}
    </Hit>
  );
  const label = (f: Field, text: string) => (
    <Hit onClick={() => focusField(f)}>
      <Text
        {...(field === f ? { bold: true } : {})}
        {...(c.quiet && field !== f ? { color: c.quiet } : {})}
      >
        {`${field === f ? m.cursor : " "} ${text.toUpperCase()}`}
      </Text>
    </Hit>
  );

  const steps: Step[] = [
    { text: `${finalName || "your worker"} is ready` },
    { text: "waiting for its first reply" },
  ];
  const cmdLines = cli
    ? spawnCommand({ cli: cli.cli, folder, window: inWindow, name: finalName, task })
    : [];

  return (
    <Box flexDirection="row" height={props.rows}>
      <Box flexDirection="column" width={wide ? split.mainW : mainW} flexShrink={0}>
        {installed.length === 0 ? (
          <Text dimColor>
            {state.setup
              ? "No CLI found. Set one up on screen 4 first."
              : `Looking for your CLIs${m.ellipsis}`}
          </Text>
        ) : (
          <>
            {label("cli", "CLI")}
            <Box flexDirection="column" marginLeft={2}>
              {installed.map((x, i) => (
                <Hit
                  key={x.cli}
                  onClick={() => {
                    if (busy) return;
                    setCliIx(i);
                    setField("cli");
                  }}
                >
                  <Text>{`${i === cliIx ? m.radioOn : m.radioOff} ${x.label}`}</Text>
                  {x.status === "not-set-up" || x.status === "needs-update" ? (
                    <Text
                      dimColor
                    >{`  ${x.status === "not-set-up" ? "not set up yet" : "needs update"}`}</Text>
                  ) : null}
                </Hit>
              ))}
            </Box>
            {label("folder", "Folder")}
            {field_(
              "folder",
              <TextBox
                key={folderKey}
                value={folder}
                onChange={setFolder}
                onSubmit={() => move(1)}
                focus={active && field === "folder"}
                placeholder="~/code/my-project"
              />,
            )}
            {label("name", "Name")}
            {field_(
              "name",
              <TextBox
                value={name}
                onChange={setName}
                onSubmit={() => move(1)}
                focus={active && field === "name"}
                placeholder={suggested}
              />,
            )}
            {label("task", "Task")}
            {field_(
              "task",
              <TextBox
                value={task}
                onChange={setTask}
                onSubmit={() => void start()}
                focus={active && field === "task"}
                multiline
                placeholder="What should it start on? (optional)"
              />,
            )}
            {label("window", "Where")}
            <Hit
              marginLeft={2}
              onClick={() => {
                if (busy) return;
                setField("window");
                setInWindow(!inWindow);
              }}
            >
              <Text>{`${inWindow ? "[x]" : "[ ]"} in a window, so you can watch it`}</Text>
            </Hit>
            <Text> </Text>
            {busy ? (
              <Text>
                <Spinner tick={tick} />
                {` Starting ${finalName}${m.ellipsis}`}
              </Text>
            ) : (
              <Box>
                <Hit onClick={() => void start()}>
                  <Text bold>{`${m.enter} Start`}</Text>
                </Hit>
                <Text dimColor>{"   Tab next   "}</Text>
                <Hit onClick={() => go("sessions")}>
                  <Text dimColor>{"Esc cancel"}</Text>
                </Hit>
              </Box>
            )}
            {error ? (
              <Text {...(c.error ? { color: c.error } : {})}>{`${m.error} ${error}`}</Text>
            ) : null}
          </>
        )}
      </Box>
      {wide ? (
        <Pane width={split.panelW} height={props.rows}>
          <Label>After you press ⏎</Label>
          {steps.map((s, i) => (
            <Box key={s.text}>
              {busy && i === 0 ? <Spinner tick={tick} /> : <Text dimColor>{m.pending}</Text>}
              <Text> </Text>
              <Ell width={sideW - 2} {...(busy ? {} : { dim: true })}>
                {s.text}
              </Ell>
            </Box>
          ))}
          <Text> </Text>
          <Label>Same as typing</Label>
          <Card width={sideW}>
            {cmdLines.map((l) => (
              <Text key={l} wrap="wrap">
                {l}
              </Text>
            ))}
          </Card>
        </Pane>
      ) : null}
    </Box>
  );
}
