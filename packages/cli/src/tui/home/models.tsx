/** "Worker models": the default model and effort background workers get, per CLI. */
import { type MenuItem, type ModelMenu, modelLabel, type WorkerModelChoice } from "@conveno/core";
import type { CliKind } from "@conveno/protocol";
import { Text, useInput } from "ink";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { AppActions, WorkerModelsData } from "../contract.js";
import { Frame, Spinner } from "../kit/index.js";
import { strong, tint, useKit } from "../kit/util.js";
import { cut, ScrollList } from "../ui.js";

export interface WorkerModelsProps {
  actions: Pick<
    AppActions,
    "getWorkerModels" | "setWorkerModels" | "probeModelMenu" | "rememberModelMenu"
  >;
  /** Rows the lists may use. */
  height: number;
  onBack(): void;
  /** Called after the choice is saved, with the line to say. */
  onSaved(text: string): void;
  onFailed(e: unknown): void;
}

type View =
  | { k: "clis" }
  | { k: "models"; cli: CliKind; state: "loading" | "ready" | "error"; message?: string }
  | { k: "efforts"; cli: CliKind; model?: string };

interface Row {
  id: string;
  label: string;
  hint?: string;
}

const DEFAULT_ROW: Row = { id: "", label: "CLI default" };

const rowsOf = (items: readonly MenuItem[]): Row[] => [
  DEFAULT_ROW,
  ...items.map((m) => ({
    id: m.value,
    label: m.name,
    ...(m.name !== m.value ? { hint: m.value } : {}),
  })),
];

/** Index of `value` in `rows`, with the "CLI default" row at 0 for nothing. */
const indexOf = (rows: Row[], value: string | undefined): number =>
  Math.max(0, value === undefined ? 0 : rows.findIndex((r) => r.id === value));

const KEYS = [
  { k: "↑↓", label: "move" },
  { k: "enter", label: "choose" },
  { k: "esc", label: "back" },
];

export function WorkerModelsScreen({
  actions,
  height,
  onBack,
  onSaved,
  onFailed,
}: WorkerModelsProps) {
  const k = useKit();
  const [data, setData] = useState<WorkerModelsData | undefined>();
  const [view, setView] = useState<View>({ k: "clis" });
  const [focus, setFocus] = useState(0);
  /** Counts asks, so an answer that arrives after the person went back is dropped. */
  const asked = useRef(0);

  useEffect(() => {
    let live = true;
    void actions
      .getWorkerModels()
      .then((d) => {
        if (live) setData(d);
      })
      .catch(() => {
        if (live) setData({ clis: [], choices: {}, menus: {} });
      });
    return () => {
      live = false;
    };
  }, [actions]);

  const nameOf = (cli: CliKind): string => data?.clis.find((c) => c.cli === cli)?.name ?? cli;
  const choiceOf = (cli: CliKind): WorkerModelChoice | undefined => data?.choices[cli];

  /** The rows on screen now, and which of them is the saved choice. */
  const listing = (): { rows: Row[]; saved?: string } | undefined => {
    if (!data) return undefined;
    if (view.k === "clis") {
      return { rows: data.clis.map((c) => ({ id: c.cli, label: c.name })) };
    }
    const menu = data.menus[view.cli];
    if (view.k === "models") {
      if (view.state !== "ready" || !menu) return undefined;
      return { rows: rowsOf(menu.models), saved: choiceOf(view.cli)?.model };
    }
    return { rows: rowsOf(menu?.efforts ?? []), saved: choiceOf(view.cli)?.effort };
  };
  const list = listing();

  const ask = (cli: CliKind): void => {
    asked.current += 1;
    const n = asked.current;
    setView({ k: "models", cli, state: "loading" });
    const fail = (message: string): void => {
      if (n === asked.current) setView({ k: "models", cli, state: "error", message });
    };
    actions.probeModelMenu(cli).then(
      async (r) => {
        if (n !== asked.current) return;
        if (!r.ok) return fail(r.message);
        await actions.rememberModelMenu(cli, r.menu).catch(() => undefined);
        if (n !== asked.current) return;
        const menu: ModelMenu = r.menu;
        setData((d) => (d ? { ...d, menus: { ...d.menus, [cli]: menu } } : d));
        setFocus(indexOf(rowsOf(menu.models), data?.choices[cli]?.model));
        setView({ k: "models", cli, state: "ready" });
      },
      (e: unknown) => fail(e instanceof Error ? e.message : String(e)),
    );
  };

  const openModels = (cli: CliKind): void => {
    const menu = data?.menus[cli];
    if (!menu) {
      ask(cli);
      return;
    }
    setFocus(indexOf(rowsOf(menu.models), choiceOf(cli)?.model));
    setView({ k: "models", cli, state: "ready" });
  };

  const save = (cli: CliKind, model: string | undefined, effort: string | undefined): void => {
    if (!data) return;
    const entry: WorkerModelChoice = {
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    };
    const next = { ...data.choices };
    if (model || effort) next[cli] = entry;
    else delete next[cli];
    actions
      .setWorkerModels(next)
      .then(
        () => onSaved(`${nameOf(cli)} workers: ${modelLabel(entry) ?? "CLI default"}`),
        onFailed,
      );
  };

  const pick = (i: number): void => {
    const row = list?.rows[i];
    if (!row || !data) return;
    if (view.k === "clis") {
      openModels(row.id as CliKind);
      return;
    }
    const menu = data.menus[view.cli];
    if (view.k === "models") {
      const model = row.id === "" ? undefined : row.id;
      if (!menu || menu.efforts.length === 0) {
        save(view.cli, model, undefined);
        return;
      }
      setFocus(indexOf(rowsOf(menu.efforts), choiceOf(view.cli)?.effort));
      setView({ k: "efforts", cli: view.cli, ...(model ? { model } : {}) });
      return;
    }
    save(view.cli, view.model, row.id === "" ? undefined : row.id);
  };

  useInput((input, key) => {
    if (key.escape) {
      if (view.k === "clis") return onBack();
      asked.current += 1;
      if (view.k === "efforts") {
        const menu = data?.menus[view.cli];
        setFocus(indexOf(rowsOf(menu?.models ?? []), view.model));
        return setView({ k: "models", cli: view.cli, state: "ready" });
      }
      const at = data?.clis.findIndex((c) => c.cli === view.cli) ?? 0;
      setFocus(Math.max(0, at));
      return setView({ k: "clis" });
    }
    if (view.k === "models" && input === "r" && view.state !== "loading") return ask(view.cli);
    if (!list) return;
    const last = list.rows.length - 1;
    if (key.downArrow || input === "j") setFocus(Math.min(last, focus + 1));
    else if (key.upArrow || input === "k") setFocus(Math.max(0, focus - 1));
    else if (key.return) pick(Math.min(focus, last));
  });

  if (!data) {
    return (
      <Frame keys={[{ k: "esc", label: "back" }]}>
        <Text {...k.quiet}>Reading your choices…</Text>
      </Frame>
    );
  }

  const pointer = k.ascii ? ">" : "›";
  const width = 78;
  const renderRow = (row: Row, on: boolean, note?: (r: Row) => string | undefined): ReactNode => {
    const tail = note?.(row);
    const text = `${on ? pointer : " "} ${row.label}`;
    return (
      <Text wrap="truncate">
        <Text {...(on ? { ...tint(k.c.entry), ...strong(k) } : k.ink)}>
          {cut(text, width, k.ascii)}
        </Text>
        {row.hint ? <Text {...k.quiet}>{`  ${row.hint}`}</Text> : null}
        {tail ? <Text {...k.quiet}>{`  ${tail}`}</Text> : null}
      </Text>
    );
  };
  const show = (note?: (r: Row) => string | undefined): ReactNode =>
    list ? (
      <ScrollList
        items={list.rows}
        selected={Math.min(focus, list.rows.length - 1)}
        height={height}
        keyOf={(r) => r.id || "default"}
        renderItem={(r, on) => renderRow(r, on, note)}
        onSelect={setFocus}
        onActivate={pick}
      />
    ) : null;

  if (view.k === "clis") {
    if (data.clis.length === 0) {
      return (
        <Frame title="Worker models" keys={[{ k: "esc", label: "back" }]}>
          <Text {...k.quiet}>No tool can run in the background yet. Set up tools first.</Text>
        </Frame>
      );
    }
    return (
      <Frame
        title="Worker models"
        subtitle="The model and effort background workers get, when nobody asks for one."
        keys={KEYS}
      >
        {show((r) => modelLabel(data.choices[r.id as CliKind]) ?? "CLI default")}
      </Frame>
    );
  }

  const name = nameOf(view.cli);
  if (view.k === "models") {
    if (view.state === "loading") {
      return (
        <Frame title={`${name} models`} keys={[{ k: "esc", label: "back" }]}>
          <Spinner label={`Asking ${name} for its models…`} />
        </Frame>
      );
    }
    if (view.state === "error") {
      return (
        <Frame
          title={`${name} models`}
          keys={[
            { k: "r", label: "try again" },
            { k: "esc", label: "back" },
          ]}
        >
          <Text {...k.ink}>{`${name} did not list its models.`}</Text>
          <Text {...k.quiet}>{view.message}</Text>
        </Frame>
      );
    }
    const menu = data.menus[view.cli];
    return (
      <Frame
        title={`${name} model`}
        subtitle={menu?.at ? "From the CLI's own list. Press r to ask it again." : undefined}
        keys={[...KEYS, { k: "r", label: "ask again" }]}
      >
        {menu && menu.models.length === 0 ? (
          <Text {...k.quiet}>{`${name} did not offer a model choice.`}</Text>
        ) : null}
        {show((r) => (r.id === (choiceOf(view.cli)?.model ?? "") ? "current" : undefined))}
      </Frame>
    );
  }

  return (
    <Frame
      title={`${name} effort`}
      subtitle={view.model ? `For ${view.model}.` : undefined}
      keys={KEYS}
    >
      {show((r) => (r.id === (choiceOf(view.cli)?.effort ?? "") ? "current" : undefined))}
    </Frame>
  );
}
