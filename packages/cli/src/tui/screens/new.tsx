/** Screen 3: Start a new worker. */
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { SPAWN_TABLE } from "@conveno/core";
import { Box, Text, useInput } from "ink";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CliCheck, ScreenProps } from "../contract.js";
import { Card, Ell, Label, Pane, paneInner, splitWidths, TextBox, useTheme } from "../ui.js";
import { Hit, Spinner, useMarks, useTick } from "./kit.js";

export type Mode = "acp" | "visible" | "headless";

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
  mode: Mode;
  name: string;
  task: string;
  auto: boolean;
}): string[] {
  const parts = ["conveno", "spawn", p.cli, "--cwd", quote(p.folder)];
  if (p.name) parts.push("--name", quote(p.name));
  if (p.mode === "acp") parts.push("--acp");
  if (p.mode === "headless") parts.push("--headless", "--one-shot");
  if (p.task.trim()) parts.push("--task", quote(p.task.trim().replace(/\s*\n\s*/g, " ")));
  const lines = [parts.join(" ")];
  if (p.auto) lines.push(`conveno auto on ${p.name || "<name>"}`);
  return lines;
}

/** Can this CLI be driven in the background and kept running (the ACP route)? */
export const supportsAlwaysOn = (cli: string): boolean => Boolean(SPAWN_TABLE[cli]?.acp);
const needsHelper = (cli: string): boolean => Boolean(SPAWN_TABLE[cli]?.acp?.adapterPackage);

const MODES: { id: Mode; title: string; hint: string }[] = [
  { id: "acp", title: "Always on", hint: "wakes up whenever it gets a message" },
  { id: "visible", title: "In a new window", hint: "you can watch it work" },
  { id: "headless", title: "One task", hint: "does the job, then stops" },
];

type Field = "cli" | "folder" | "mode" | "name" | "task" | "auto";
const ORDER: Field[] = ["cli", "folder", "mode", "name", "task", "auto"];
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
  const [modeIx, setModeIx] = useState(1);
  const [name, setName] = useState("");
  const [task, setTask] = useState("");
  const [auto, setAuto] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const asked = useRef(false);

  const cli: CliCheck | undefined = installed[Math.min(cliIx, installed.length - 1)];
  const modes = useMemo(
    () => MODES.filter((x) => x.id !== "acp" || (cli ? supportsAlwaysOn(cli.cli) : false)),
    [cli],
  );
  const mode = modes[Math.min(modeIx, modes.length - 1)]?.id ?? "visible";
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
      { key: "Space", label: "choose" },
      { key: m.enter, label: "start" },
      { key: "Esc", label: "cancel" },
    ]);
  }, [setKeys, m.enter]);

  const start = useCallback(async () => {
    if (busy) return;
    if (!cli) return setError("No CLI found yet. Set one up on screen 5.");
    if (mode === "headless" && !task.trim()) {
      setField("task");
      return setError("Say what the task is. A one-task worker stops when it's done.");
    }
    setError(undefined);
    setBusy(true);
    try {
      const res = await actions.spawn({
        cli: cli.cli,
        cwd: expandPath(folder, home, cwd),
        mode,
        name: finalName,
        prompt: task.trim(),
        auto,
      });
      toast(`Started ${finalName}`, "ok");
      if (res.sessionId) go("sessions", res.sessionId);
      else go("sessions");
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : "It did not start.");
    }
  }, [busy, cli, mode, task, actions, folder, home, cwd, finalName, auto, toast, go]);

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
      if (field === "mode") {
        if (key.upArrow) return setModeIx(Math.max(0, modeIx - 1));
        if (key.downArrow) return setModeIx(Math.min(modes.length - 1, modeIx + 1));
        if (key.return) return move(1);
        return;
      }
      if (field === "auto") {
        if (input === " ") return setAuto(!auto);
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
    ...(mode === "acp" && cli && needsHelper(cli.cli)
      ? [{ text: `getting the ${cli.label} helper (first time only)` }]
      : []),
    { text: `${finalName || "your worker"} is ready` },
    { text: "waiting for its first reply" },
  ];
  const cmdLines = cli
    ? spawnCommand({ cli: cli.cli, folder, mode, name: finalName, task, auto })
    : [];

  return (
    <Box flexDirection="row" height={props.rows}>
      <Box flexDirection="column" width={wide ? split.mainW : mainW} flexShrink={0}>
        {installed.length === 0 ? (
          <Text dimColor>
            {state.setup
              ? "No CLI found. Set one up on screen 5 first."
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
            {label("mode", "How it runs")}
            <Box flexDirection="column" marginLeft={2}>
              {modes.map((x, i) => (
                <Hit
                  key={x.id}
                  onClick={() => {
                    if (busy) return;
                    setModeIx(i);
                    setField("mode");
                  }}
                >
                  <Text wrap="truncate-end">
                    <Text {...(i === modeIx && field === "mode" ? { bold: true } : {})}>
                      {`${i === modeIx ? m.radioOn : m.radioOff} ${x.title}`}
                    </Text>
                    <Text dimColor>{`  ${x.hint}`}</Text>
                  </Text>
                </Hit>
              ))}
            </Box>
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
                placeholder={
                  mode === "headless" ? "What should it do?" : "What should it start on? (optional)"
                }
              />,
            )}
            {label("auto", "Auto")}
            <Hit
              marginLeft={2}
              onClick={() => {
                if (busy) return;
                setField("auto");
                setAuto(!auto);
              }}
            >
              <Text>{`${auto ? "[x]" : "[ ]"} reply on its own, without waiting for you`}</Text>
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
