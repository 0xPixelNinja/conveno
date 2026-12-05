/** "Start a helper": pick a tool, say what it should do, check the details, start it. */
import { cleanModelName } from "@conveno/core";
import { Box, Text } from "ink";
import { useEffect, useRef, useState } from "react";
import { ACCESS_TEXT, WORKER_ACCESS, type WorkerAccess } from "../../worker-access.js";
import type { AppActions, WorkerModelsData } from "../contract.js";
import { cutCells, Spinner, useKeys } from "../kit/index.js";
import { tint, useKit } from "../kit/util.js";
import { TextBox } from "../ui.js";
import { Keys, Lead, type ListRow, PickList, Quiet, useRoom } from "./parts.js";
import { reasonOf } from "./util.js";

export interface HelperTool {
  cli: string;
  /** The name to show, such as "Codex". */
  name: string;
}

export interface StartHelperProps {
  actions: Pick<AppActions, "spawn" | "workFolder" | "getWorkerAccess" | "getWorkerModels">;
  /** The tools that are set up and can run in the background. */
  tools: HelperTool[];
  onBack(): void;
  /** Called once it started, with the name it registered under. */
  onStarted(label: string, name?: string): void;
}

type Phase = "tool" | "task" | "options" | "access" | "model" | "working" | "failed";

export function StartHelperScreen({ actions, tools, onBack, onStarted }: StartHelperProps) {
  const k = useKit();
  const room = useRoom();
  const [phase, setPhase] = useState<Phase>(tools.length === 1 ? "task" : "tool");
  const [tool, setTool] = useState<HelperTool | undefined>(
    tools.length === 1 ? tools[0] : undefined,
  );
  const [task, setTask] = useState("");
  const [access, setAccess] = useState<WorkerAccess | undefined>();
  const [model, setModel] = useState("");
  const [focus, setFocus] = useState(0);
  const [error, setError] = useState<string | undefined>();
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

  const go = (next: Phase, at = 0): void => {
    setFocus(at);
    setPhase(next);
  };
  const back = (): void => {
    if (phase === "tool" || (phase === "task" && tools.length === 1)) onBack();
    else if (phase === "task")
      go(
        "tool",
        Math.max(
          0,
          tools.findIndex((t) => t.cli === tool?.cli),
        ),
      );
    else if (phase === "options") go("task");
    else if (phase === "access") go("options", 1);
    else if (phase === "model") go("options", 2);
    else if (phase === "failed") go("options");
  };
  useKeys((_input, key) => {
    if (key.escape && phase !== "working") back();
  });

  const defaultModel = tool
    ? (saved.models?.choices as Record<string, { model?: string }> | undefined)?.[tool.cli]?.model
    : undefined;
  const accessLabel = ACCESS_TEXT[access ?? saved.access].label;

  const start = (): void => {
    if (!tool) return;
    const picked = tool;
    setPhase("working");
    const cleanModel = cleanModelName(model);
    void actions
      .spawn({
        cli: picked.cli,
        cwd: "",
        window: false,
        prompt: task.trim(),
        ...(access ? { access } : {}),
        ...(cleanModel ? { model: cleanModel } : {}),
      })
      .then(
        (res) => {
          if (live.current) onStarted(picked.name, res.name);
        },
        (e: unknown) => {
          if (!live.current) return;
          setError(reasonOf(e, `Couldn't start ${picked.name}.`));
          setPhase("failed");
        },
      );
  };

  const esc = { k: "esc", label: "back", run: back };
  const listH = Math.max(1, room.height - 5);

  if (phase === "working") {
    return (
      <Box flexDirection="column" width={room.width}>
        <Spinner label={`Starting ${tool?.name ?? "the helper"}…`} />
        <Quiet>The first start can take a minute.</Quiet>
      </Box>
    );
  }

  if (phase === "failed") {
    return (
      <Box flexDirection="column" width={room.width}>
        <Lead>{`Couldn't start ${tool?.name ?? "the helper"}.`}</Lead>
        <Text wrap="wrap" {...tint(k.c.error)}>
          {error}
        </Text>
        <Keys keys={[{ k: "enter", label: "try again", run: start }, esc]} width={room.width} />
        <RetryKey onEnter={start} />
      </Box>
    );
  }

  if (phase === "tool") {
    const rows: ListRow[] = tools.map((t) => ({ id: t.cli, label: t.name }));
    const choose = (i: number): void => {
      const t = tools[i];
      if (!t) return;
      setTool(t);
      go("task");
    };
    return (
      <Box flexDirection="column" width={room.width}>
        <Lead>Which tool should do the work?</Lead>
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
        <Lead>{`What should ${tool?.name ?? "it"} do?`}</Lead>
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
            {error}
          </Text>
        ) : null}
        <Keys keys={[{ k: "enter", label: "next" }, esc]} width={room.width} />
      </Box>
    );
  }

  if (phase === "model") {
    return (
      <Box flexDirection="column" width={room.width}>
        <Lead>Which model?</Lead>
        <Quiet>Type the tool's own name for it, or leave this empty to use the default.</Quiet>
        <Box marginTop={1}>
          <Text {...tint(k.c.entry)}>{k.ascii ? "> " : "› "}</Text>
          <TextBox
            value={model}
            onChange={setModel}
            onSubmit={() => go("options", 2)}
            focus
            placeholder={defaultModel ?? "the tool's own default"}
          />
        </Box>
        <Keys keys={[{ k: "enter", label: "done" }, esc]} width={room.width} />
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
      go("options", 1);
    };
    return (
      <Box flexDirection="column" width={room.width}>
        <Lead>What may it do?</Lead>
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
  const rows: ListRow[] = [
    { id: "start", label: `Start ${tool?.name ?? "it"}` },
    { id: "access", label: "What it may do", note: accessLabel },
    { id: "model", label: "Model", note: model.trim() || defaultModel || "default" },
  ];
  const choose = (i: number): void => {
    const row = rows[i];
    if (row?.id === "start") start();
    else if (row?.id === "access") go("access", access ? WORKER_ACCESS.indexOf(access) + 1 : 0);
    else if (row?.id === "model") go("model");
  };
  return (
    <Box flexDirection="column" width={room.width}>
      <Lead>{`Start ${tool?.name ?? "a helper"}?`}</Lead>
      <Quiet>{`Works in ${actions.workFolder()}`}</Quiet>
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

/** Enter on the failed page tries again. */
function RetryKey({ onEnter }: { onEnter(): void }) {
  useKeys((_input, key) => {
    if (key.return) onEnter();
  });
  return null;
}
