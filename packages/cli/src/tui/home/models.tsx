/** "Helper models": the default model and effort background helpers get, per CLI. */
import { type MenuItem, type ModelMenu, modelLabel, type WorkerModelChoice } from "@conveno/core";
import type { CliKind } from "@conveno/protocol";
import { Box, Text } from "ink";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { AppActions, WorkerModelsData } from "../contract.js";
import { cutCells, type KeyHint, Spinner, useKeys } from "../kit/index.js";
import { prevBoundary } from "../kit/text.js";
import { useKit } from "../kit/util.js";
import { Keys, Lede, type ListRow, PickList, Quiet, useRoom } from "./parts.js";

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

type Row = ListRow;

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

/** True for a key that types text into the filter. */
const typed = (input: string, key: { ctrl: boolean; meta: boolean }): boolean =>
  input.length > 0 && !key.ctrl && !key.meta && [...input].every((ch) => ch >= " ");

export function WorkerModelsScreen({
  actions,
  height,
  onBack,
  onSaved,
  onFailed,
}: WorkerModelsProps) {
  const k = useKit();
  const room = useRoom();
  const [data, setData] = useState<WorkerModelsData | undefined>();
  const [view, setView] = useState<View>({ k: "clis" });
  const [focus, setFocus] = useState(0);
  /** The filter typed over a model list. `typing` is on once a letter went in or after `/`. */
  const [query, setQuery] = useState("");
  const [typing, setTyping] = useState(false);
  /** Counts asks, so an answer that arrives after the person went back is dropped. */
  const asked = useRef(0);
  /** Stops the probe that is running, if any. */
  const probing = useRef<AbortController | undefined>(undefined);
  const stopProbe = (): void => {
    probing.current?.abort();
    probing.current = undefined;
  };
  useEffect(() => () => probing.current?.abort(), []);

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
  const listed = listing();
  const filterable = view.k === "models";
  const q = query.trim().toLowerCase();
  const list =
    listed && filterable && q
      ? {
          ...listed,
          rows: listed.rows.filter((r) => `${r.label} ${r.hint ?? ""}`.toLowerCase().includes(q)),
        }
      : listed;
  /** Show another step, starting on row `at`, with no filter. */
  const show = (next: View, at: number): void => {
    setQuery("");
    setTyping(false);
    setFocus(at);
    setView(next);
  };

  const ask = (cli: CliKind): void => {
    stopProbe();
    const ac = new AbortController();
    probing.current = ac;
    asked.current += 1;
    const n = asked.current;
    show({ k: "models", cli, state: "loading" }, 0);
    const fail = (message: string): void => {
      if (n === asked.current) setView({ k: "models", cli, state: "error", message });
    };
    actions.probeModelMenu(cli, ac.signal).then(
      async (r) => {
        if (probing.current === ac) probing.current = undefined;
        if (n !== asked.current) return;
        if (!r.ok) return fail(r.message);
        await actions.rememberModelMenu(cli, r.menu).catch(() => undefined);
        if (n !== asked.current) return;
        const menu: ModelMenu = r.menu;
        setData((d) => (d ? { ...d, menus: { ...d.menus, [cli]: menu } } : d));
        show(
          { k: "models", cli, state: "ready" },
          indexOf(rowsOf(menu.models), data?.choices[cli]?.model),
        );
      },
      (e: unknown) => {
        if (probing.current === ac) probing.current = undefined;
        fail(e instanceof Error ? e.message : String(e));
      },
    );
  };

  const openModels = (cli: CliKind): void => {
    const menu = data?.menus[cli];
    if (!menu) {
      ask(cli);
      return;
    }
    show({ k: "models", cli, state: "ready" }, indexOf(rowsOf(menu.models), choiceOf(cli)?.model));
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
        () => onSaved(`${nameOf(cli)} helpers: ${modelLabel(entry) ?? "CLI default"}`),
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
      show(
        { k: "efforts", cli: view.cli, ...(model ? { model } : {}) },
        indexOf(rowsOf(menu.efforts), choiceOf(view.cli)?.effort),
      );
      return;
    }
    save(view.cli, view.model, row.id === "" ? undefined : row.id);
  };

  const back = (): void => {
    if (view.k === "clis") {
      onBack();
      return;
    }
    stopProbe();
    asked.current += 1;
    if (view.k === "efforts") {
      const menu = data?.menus[view.cli];
      show(
        { k: "models", cli: view.cli, state: "ready" },
        indexOf(rowsOf(menu?.models ?? []), view.model),
      );
      return;
    }
    const at = data?.clis.findIndex((c) => c.cli === view.cli) ?? 0;
    show({ k: "clis" }, Math.max(0, at));
  };
  const again = (): void => {
    if (view.k === "models" && view.state !== "loading") ask(view.cli);
  };

  useKeys((input, key) => {
    if (key.escape) {
      // The first esc clears the filter.
      if (typing || query) {
        setQuery("");
        setTyping(false);
        return setFocus(0);
      }
      return back();
    }
    if (view.k === "models" && view.state === "ready") {
      if (key.backspace || key.delete) {
        setQuery((s) => s.slice(0, prevBoundary(s, s.length)));
        return setFocus(0);
      }
      if (!typing && input === "/") return setTyping(true);
      // j, k and r keep their meaning until the filter is in use.
      if (typed(input, key) && (typing || !["j", "k", "r"].includes(input))) {
        setTyping(true);
        setQuery((s) => s + input);
        return setFocus(0);
      }
    }
    if (input === "r" && !typing) again();
  });

  const esc: KeyHint = { k: "esc", label: "back", run: back };
  const frame = (body: ReactNode, keys: KeyHint[]): ReactNode => (
    <Box flexDirection="column" width={room.width}>
      {body}
      <Keys keys={keys} width={room.width} />
    </Box>
  );

  if (!data) return frame(<Quiet>Reading your choices…</Quiet>, [esc]);

  /** `fixed`: rows the step uses besides the list (lede, sub lines, blanks, filter, key bar). */
  const listOf = (fixed: number, note?: (r: Row) => string | undefined): ReactNode =>
    list && list.rows.length > 0 ? (
      <PickList
        rows={list.rows.map((r) => {
          const n = note?.(r);
          return n ? { ...r, note: n } : r;
        })}
        selected={focus}
        width={room.width}
        height={Math.max(1, Math.min(height, room.height - fixed))}
        onSelect={setFocus}
        onActivate={pick}
        vim={!typing}
      />
    ) : q ? (
      <Quiet>Nothing matches.</Quiet>
    ) : null;
  const keys = (extra: KeyHint[] = []): KeyHint[] => [
    { k: "↑↓", label: "move" },
    {
      k: "enter",
      label: "choose",
      run: () => pick(Math.min(focus, (list?.rows.length ?? 1) - 1)),
    },
    ...extra,
    esc,
  ];

  if (view.k === "clis") {
    if (data.clis.length === 0) {
      return frame(
        <Quiet>
          No tool can run in the background yet. Use Your tools in the menu to set up first.
        </Quiet>,
        [esc],
      );
    }
    return frame(
      <>
        <Quiet>The model and effort background helpers get, when nobody asks for one.</Quiet>
        <Box marginTop={1}>
          {listOf(4, (r) => modelLabel(data.choices[r.id as CliKind]) ?? "CLI default")}
        </Box>
      </>,
      keys(),
    );
  }

  const name = nameOf(view.cli);
  if (view.k === "models") {
    if (view.state === "loading") {
      return frame(<Spinner label={`Asking ${name} for its models…`} />, [esc]);
    }
    if (view.state === "error") {
      return frame(
        <>
          <Lede>{`${name} did not list its models.`}</Lede>
          <Quiet>{view.message}</Quiet>
        </>,
        [{ k: "r", label: "try again", run: again }, esc],
      );
    }
    const menu = data.menus[view.cli];
    const pointer = k.ascii ? ">" : "›";
    return frame(
      <>
        <Lede>{`${name} model`}</Lede>
        {menu?.at ? <Quiet>From the CLI's own list. Press r to ask it again.</Quiet> : null}
        {menu && menu.models.length === 0 ? (
          <Quiet>{`${name} did not offer a model choice.`}</Quiet>
        ) : null}
        <Box marginTop={1}>
          <Text wrap="truncate">
            <Text {...k.quiet}>{`${pointer} `}</Text>
            {query ? <Text {...k.ink}>{cutCells(query, room.width - 3, k.ascii)}</Text> : null}
            {typing ? <Text inverse> </Text> : null}
            {query ? null : (
              <Text {...k.quiet}>
                {typing ? "Type to filter" : "Type to filter (/ first for j, k or r)"}
              </Text>
            )}
          </Text>
        </Box>
        {listOf(menu?.at ? 6 : 5, (r) =>
          r.id === (choiceOf(view.cli)?.model ?? "") ? "current" : undefined,
        )}
      </>,
      keys([{ k: "r", label: "ask again", run: again }]),
    );
  }

  return frame(
    <>
      <Lede>{`${name} effort`}</Lede>
      {view.model ? <Quiet>{`For ${view.model}.`}</Quiet> : null}
      <Box marginTop={1}>
        {listOf(view.model ? 5 : 4, (r) =>
          r.id === (choiceOf(view.cli)?.effort ?? "") ? "current" : undefined,
        )}
      </Box>
    </>,
    keys(),
  );
}
