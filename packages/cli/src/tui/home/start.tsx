/** "Start a helper": pick a tool, say what it should do, check the details, start it. */
import { cleanModelName } from "@conveno/core";
import { Box, Text } from "ink";
import { useEffect, useRef, useState } from "react";
import { ACCESS_TEXT, WORKER_ACCESS, type WorkerAccess } from "../../helper-access.js";
import type { AppActions, HelperBlock, WorkerModelsData } from "../contract.js";
import { cutCells, Spinner, useKeys, wrapWords } from "../kit/index.js";
import { tint, useKit } from "../kit/util.js";
import { TextBox } from "../ui.js";
import { Keys, Lede, type ListRow, PickList, Quiet, useRoom } from "./parts.js";
import { reasonOf } from "./util.js";

export interface HelperTool {
  cli: string;
  /** The name to show, such as "Codex". */
  name: string;
  /** Set up, but cannot run in the background yet. Shown greyed with the reason. */
  blocked?: HelperBlock;
}

/** Why a tool is greyed in the list, in a few words. */
const BLOCKED_WORDS: Record<HelperBlock, string> = {
  "adapter-missing": "needs its helper add-on",
  "no-npx": "needs Node.js first",
  "acp-missing": "can't run in the background yet",
};

/** A refused start in app words. Codes come from core's `SpawnError`; anything else is shown as is. */
function startErrorText(code: string | undefined, tool: string): string | undefined {
  switch (code) {
    case "outside-home":
      return "This folder is outside your home folder. Helpers can only start inside it.";
    case "adapter-missing":
      return `${tool} needs its helper add-on. Turn on Helper downloads under Helper settings in the menu, or choose another tool.`;
    case "no-npx":
      return `${tool} needs Node.js to get its helper add-on. Install Node.js, or choose another tool.`;
    case "acp-missing":
      return `${tool} can't run as a helper here yet. Choose another tool.`;
    case "no-window":
      return "A window can't open on this computer. Start it in the background instead.";
    default:
      return undefined;
  }
}

export interface StartHelperProps {
  actions: Pick<
    AppActions,
    "spawn" | "workFolder" | "resolveFolder" | "getWorkerAccess" | "getWorkerModels"
  >;
  /** The tools that are set up and can run in the background. */
  tools: HelperTool[];
  /** A terminal window can open on this computer: offer "Where". */
  windows?: boolean;
  /** Opens the Helper downloads setting. Offered when a tool needs its add-on. */
  onOpenDownloads?(): void;
  onBack(): void;
  /** Called once it started, with the name it registered under. */
  onStarted(label: string, name?: string): void;
}

type Phase =
  | "tool"
  | "task"
  | "options"
  | "where"
  | "access"
  | "model"
  | "effort"
  | "folder"
  | "working"
  | "failed";
type Where = "background" | "window";

export function StartHelperScreen({
  actions,
  tools,
  windows = false,
  onOpenDownloads,
  onBack,
  onStarted,
}: StartHelperProps) {
  const k = useKit();
  const room = useRoom();
  const only = tools.length === 1 && !tools[0]?.blocked ? tools[0] : undefined;
  const [phase, setPhase] = useState<Phase>(only ? "task" : "tool");
  const [tool, setTool] = useState<HelperTool | undefined>(only);
  const [task, setTask] = useState("");
  const [access, setAccess] = useState<WorkerAccess | undefined>();
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  /** What was typed for the folder, and the full path it came to once checked. Empty: the default. */
  const [folderText, setFolderText] = useState("");
  const [folderPath, setFolderPath] = useState("");
  const [folderDraft, setFolderDraft] = useState("");
  const [chosenWhere, setWhere] = useState<Where>("background");
  const [focus, setFocus] = useState(0);
  const [error, setError] = useState<string | undefined>();
  const [errorCode, setErrorCode] = useState<string | undefined>();
  const [saved, setSaved] = useState<{ access: WorkerAccess; models?: WorkerModelsData }>({
    access: "edit",
  });
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );

  useEffect(() => {
    void Promise.all([
      actions.getWorkerAccess().catch(() => undefined),
      actions.getWorkerModels().catch(() => undefined),
    ]).then(([a, m]) => {
      if (!live.current) return;
      setSaved({ access: a?.access ?? "edit", ...(m ? { models: m } : {}) });
    });
  }, [actions]);

  const where: Where = windows ? chosenWhere : "background";
  // OpenCode has no effort flag for a window.
  const hasEffort = !(where === "window" && tool?.cli === "opencode");
  const optionIds = [
    "start",
    ...(windows ? ["where"] : []),
    ...(where === "window" ? [] : ["access"]),
    "model",
    ...(hasEffort ? ["effort"] : []),
    "folder",
  ];
  const optAt = (id: string): number => Math.max(0, optionIds.indexOf(id));

  const go = (next: Phase, at = 0): void => {
    // Whatever went wrong on the step we leave is not about the one we land on.
    setError(undefined);
    setErrorCode(undefined);
    setFocus(at);
    setPhase(next);
  };
  const back = (): void => {
    if (phase === "tool" || (phase === "task" && only)) onBack();
    else if (phase === "task")
      go(
        "tool",
        Math.max(
          0,
          tools.findIndex((t) => t.cli === tool?.cli),
        ),
      );
    else if (phase === "options") go("task");
    else if (phase === "where") go("options", optAt("where"));
    else if (phase === "access") go("options", optAt("access"));
    else if (phase === "model") go("options", optAt("model"));
    else if (phase === "effort") go("options", optAt("effort"));
    else if (phase === "folder") go("options", optAt("folder"));
    else if (phase === "failed") go("options");
  };
  useKeys((_input, key) => {
    if (key.escape && phase !== "working") back();
  });

  const defaultModel = tool
    ? (saved.models?.choices as Record<string, { model?: string }> | undefined)?.[tool.cli]?.model
    : undefined;
  const defaultEffort = tool
    ? (saved.models?.choices as Record<string, { effort?: string }> | undefined)?.[tool.cli]?.effort
    : undefined;
  const effortMenu = tool
    ? ((saved.models?.menus as Record<string, { efforts?: { value: string; name: string }[] }>)?.[
        tool.cli
      ]?.efforts ?? [])
    : [];
  const folderShown = folderText.trim() || actions.workFolder();
  const accessLabel = ACCESS_TEXT[access ?? saved.access].label;

  const start = (): void => {
    if (!tool) return;
    const picked = tool;
    setPhase("working");
    const cleanModel = cleanModelName(model);
    const cleanEffort = hasEffort ? cleanModelName(effort) : undefined;
    void actions
      .spawn({
        cli: picked.cli,
        cwd: folderPath,
        window: where === "window",
        prompt: task.trim(),
        ...(access && where === "background" ? { access } : {}),
        ...(cleanModel ? { model: cleanModel } : {}),
        ...(cleanEffort ? { effort: cleanEffort } : {}),
      })
      .then(
        (res) => {
          if (live.current) onStarted(picked.name, res.name);
        },
        (e: unknown) => {
          if (!live.current) return;
          const code = (e as { code?: unknown } | null)?.code;
          setErrorCode(typeof code === "string" ? code : undefined);
          setError(
            startErrorText(typeof code === "string" ? code : undefined, picked.name) ??
              reasonOf(e, `Couldn't start ${picked.name}.`),
          );
          setPhase("failed");
        },
      );
  };

  const esc = { k: "esc", label: "back", run: back };
  const listH = Math.max(1, room.height - 5);

  if (phase === "working") {
    return (
      <Box flexDirection="column" width={room.width}>
        <Spinner
          label={`${where === "window" ? "Opening a window for" : "Starting"} ${tool?.name ?? "the helper"}…`}
        />
        <Quiet>The first start can take a minute.</Quiet>
      </Box>
    );
  }

  if (phase === "failed") {
    return (
      <Box flexDirection="column" width={room.width}>
        <Lede>{`Couldn't start ${tool?.name ?? "the helper"}.`}</Lede>
        <Text wrap="wrap" {...tint(k.c.error)}>
          {wrapWords(error ?? "", room.width)}
        </Text>
        <Keys
          keys={[
            { k: "enter", label: "try again", run: start },
            ...(errorCode === "adapter-missing" && onOpenDownloads
              ? [{ k: "d", label: "open Helper downloads", run: onOpenDownloads }]
              : []),
            esc,
          ]}
          width={room.width}
        />
        <RetryKey
          onEnter={start}
          onD={errorCode === "adapter-missing" ? onOpenDownloads : undefined}
        />
      </Box>
    );
  }

  if (phase === "tool") {
    const rows: ListRow[] = tools.map((t) => ({
      id: t.cli,
      label: t.name,
      ...(t.blocked ? { muted: true, hint: BLOCKED_WORDS[t.blocked] } : {}),
    }));
    const choose = (i: number): void => {
      const t = tools[i];
      if (!t || t.blocked) return;
      setTool(t);
      go("task");
    };
    return (
      <Box flexDirection="column" width={room.width}>
        <Lede>Which tool should do the work?</Lede>
        <Box marginTop={1}>
          <PickList
            rows={rows}
            selected={focus}
            width={room.width}
            height={listH}
            onSelect={setFocus}
            onActivate={choose}
          />
        </Box>
        <Keys
          keys={[
            { k: "↑↓", label: "move" },
            { k: "enter", label: "choose", run: () => choose(focus) },
            esc,
          ]}
          width={room.width}
        />
      </Box>
    );
  }

  if (phase === "task") {
    return (
      <Box flexDirection="column" width={room.width}>
        <Lede>{`What should ${tool?.name ?? "it"} do?`}</Lede>
        <Quiet>It works on its own and reports back to you.</Quiet>
        <Box marginTop={1}>
          <Text {...tint(k.c.entry)}>{k.ascii ? "> " : "› "}</Text>
          <TextBox
            value={task}
            onChange={(v) => {
              setTask(v);
              setError(undefined);
            }}
            onSubmit={(v) => {
              if (v.trim() === "") setError("Say what it should do.");
              else go("options");
            }}
            focus
            placeholder="for example: check the tests in api/"
          />
        </Box>
        {error ? (
          <Text wrap="wrap" {...tint(k.c.error)}>
            {wrapWords(error, room.width)}
          </Text>
        ) : null}
        <Keys keys={[{ k: "enter", label: "next" }, esc]} width={room.width} />
      </Box>
    );
  }

  if (phase === "model") {
    return (
      <Box flexDirection="column" width={room.width}>
        <Lede>Which model?</Lede>
        <Quiet>Type the tool's own name for it, or leave this empty to use the default.</Quiet>
        <Box marginTop={1}>
          <Text {...tint(k.c.entry)}>{k.ascii ? "> " : "› "}</Text>
          <TextBox
            value={model}
            onChange={setModel}
            onSubmit={() => go("options", optAt("model"))}
            focus
            placeholder={defaultModel ?? "the tool's own default"}
          />
        </Box>
        <Keys keys={[{ k: "enter", label: "done" }, esc]} width={room.width} />
      </Box>
    );
  }

  if (phase === "effort") {
    if (effortMenu.length > 0) {
      const rows: ListRow[] = [
        { id: "", label: "My default", ...(defaultEffort ? { hint: defaultEffort } : {}) },
        ...effortMenu.map((e) => ({ id: e.value, label: e.name })),
      ];
      const choose = (i: number): void => {
        const row = rows[i];
        if (!row) return;
        setEffort(row.id);
        go("options", optAt("effort"));
      };
      return (
        <Box flexDirection="column" width={room.width}>
          <Lede>How hard should it think?</Lede>
          <Box marginTop={1}>
            <PickList
              rows={rows}
              selected={focus}
              width={room.width}
              height={listH}
              onSelect={setFocus}
              onActivate={choose}
            />
          </Box>
          <Keys
            keys={[
              { k: "↑↓", label: "move" },
              { k: "enter", label: "choose", run: () => choose(focus) },
              esc,
            ]}
            width={room.width}
          />
        </Box>
      );
    }
    return (
      <Box flexDirection="column" width={room.width}>
        <Lede>How hard should it think?</Lede>
        <Quiet>Type the tool's own name for it, or leave this empty to use the default.</Quiet>
        <Box marginTop={1}>
          <Text {...tint(k.c.entry)}>{k.ascii ? "> " : "› "}</Text>
          <TextBox
            value={effort}
            onChange={setEffort}
            onSubmit={() => go("options", optAt("effort"))}
            focus
            placeholder={defaultEffort ?? "the tool's own default"}
          />
        </Box>
        <Keys keys={[{ k: "enter", label: "done" }, esc]} width={room.width} />
      </Box>
    );
  }

  if (phase === "folder") {
    const submit = (v: string): void => {
      if (v.trim() === "") {
        setFolderText("");
        setFolderPath("");
        go("options", optAt("folder"));
        return;
      }
      actions.resolveFolder(v).then(
        (full) => {
          if (!live.current) return;
          setFolderText(v.trim());
          setFolderPath(full);
          go("options", optAt("folder"));
        },
        (e: unknown) => {
          if (live.current) setError(reasonOf(e, "That is not a folder."));
        },
      );
    };
    return (
      <Box flexDirection="column" width={room.width}>
        <Lede>Which folder should it work in?</Lede>
        <Quiet>
          Type a folder, such as ~/code/api, or leave this empty for the one Conveno opened in.
        </Quiet>
        <Box marginTop={1}>
          <Text {...tint(k.c.entry)}>{k.ascii ? "> " : "› "}</Text>
          <TextBox
            value={folderDraft}
            onChange={(v) => {
              setFolderDraft(v);
              setError(undefined);
            }}
            onSubmit={submit}
            focus
            placeholder={actions.workFolder()}
          />
        </Box>
        {error ? (
          <Text wrap="wrap" {...tint(k.c.error)}>
            {wrapWords(error, room.width)}
          </Text>
        ) : null}
        <Keys keys={[{ k: "enter", label: "done" }, esc]} width={room.width} />
      </Box>
    );
  }

  if (phase === "where") {
    const rows: ListRow[] = [
      { id: "background", label: "In the background", hint: "no window; it reports back to you" },
      { id: "window", label: "In a new window", hint: "you can watch it and type to it" },
    ];
    const choose = (i: number): void => {
      setWhere(i === 1 ? "window" : "background");
      go("options", optAt("where"));
    };
    return (
      <Box flexDirection="column" width={room.width}>
        <Lede>Where should it run?</Lede>
        <Box marginTop={1}>
          <PickList
            rows={rows}
            selected={focus}
            width={room.width}
            height={listH}
            onSelect={setFocus}
            onActivate={choose}
          />
        </Box>
        <Keys
          keys={[
            { k: "↑↓", label: "move" },
            { k: "enter", label: "choose", run: () => choose(focus) },
            esc,
          ]}
          width={room.width}
        />
      </Box>
    );
  }

  if (phase === "access") {
    const rows: ListRow[] = [
      { id: "", label: "My default", hint: ACCESS_TEXT[saved.access].label },
      ...WORKER_ACCESS.map((id) => ({
        id,
        label: ACCESS_TEXT[id].label,
        hint: ACCESS_TEXT[id].hint,
      })),
    ];
    const choose = (i: number): void => {
      const row = rows[i];
      if (!row) return;
      setAccess(WORKER_ACCESS.find((a) => a === row.id));
      go("options", optAt("access"));
    };
    return (
      <Box flexDirection="column" width={room.width}>
        <Lede>What may it do?</Lede>
        <Box marginTop={1}>
          <PickList
            rows={rows}
            selected={focus}
            width={room.width}
            height={listH}
            onSelect={setFocus}
            onActivate={choose}
          />
        </Box>
        <Keys
          keys={[
            { k: "↑↓", label: "move" },
            { k: "enter", label: "choose", run: () => choose(focus) },
            esc,
          ]}
          width={room.width}
        />
      </Box>
    );
  }

  // options: the summary and the button.
  const rows: ListRow[] = optionIds.map((id) =>
    id === "start"
      ? { id, label: `Start ${tool?.name ?? "it"}` }
      : id === "where"
        ? {
            id,
            label: "Where",
            note: where === "window" ? "in a new window" : "in the background",
          }
        : id === "access"
          ? { id, label: "What it may do", note: accessLabel }
          : id === "effort"
            ? { id, label: "Effort", note: effort.trim() || defaultEffort || "default" }
            : id === "folder"
              ? { id, label: "Folder", note: folderPath ? "your folder" : "default" }
              : { id, label: "Model", note: model.trim() || defaultModel || "default" },
  );
  const choose = (i: number): void => {
    const id = rows[i]?.id;
    if (id === "start") start();
    else if (id === "where") go("where", where === "window" ? 1 : 0);
    else if (id === "access") go("access", access ? WORKER_ACCESS.indexOf(access) + 1 : 0);
    else if (id === "model") go("model");
    else if (id === "effort") {
      const at = effortMenu.findIndex((e) => e.value === effort.trim());
      go("effort", at >= 0 ? at + 1 : 0);
    } else if (id === "folder") {
      setFolderDraft(folderText);
      go("folder");
    }
  };
  return (
    <Box flexDirection="column" width={room.width}>
      <Lede>{`Start ${tool?.name ?? "a helper"}?`}</Lede>
      <Quiet>{`Works in ${folderShown}`}</Quiet>
      <Text wrap="truncate" {...k.quiet}>
        {cutCells(`Task: ${task.trim()}`, room.width, k.ascii)}
      </Text>
      <Box marginTop={1}>
        <PickList
          rows={rows}
          selected={focus}
          width={room.width}
          height={Math.max(1, room.height - 8)}
          onSelect={setFocus}
          onActivate={choose}
        />
      </Box>
      <Keys
        keys={[
          { k: "↑↓", label: "move" },
          { k: "enter", label: "choose", run: () => choose(focus) },
          esc,
        ]}
        width={room.width}
      />
    </Box>
  );
}

/** Enter on the failed page tries again; d opens the setting a tool needs. */
function RetryKey({ onEnter, onD }: { onEnter(): void; onD?: (() => void) | undefined }) {
  useKeys((input, key) => {
    if (key.return) onEnter();
    else if (input === "d" && onD) onD();
  });
  return null;
}
