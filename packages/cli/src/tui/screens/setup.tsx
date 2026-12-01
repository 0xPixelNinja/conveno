/** Screen 4: Setup. Your CLIs, extras and the checkup. */
import { Box, Text, useInput } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CliCheck, Extras, FixFile, FixOption, HealthItem, ScreenProps } from "../contract.js";
import { fixIdWith } from "../setup-data.js";
import {
  Card,
  Cell,
  CHIP_WIDTH,
  Chip,
  Ell,
  HeaderRow,
  Label,
  Pane,
  paneInner,
  plain,
  Row,
  ScrollList,
  splitWidths,
  useMouseControl,
  useTheme,
} from "../ui.js";
import { Hit, useMarks } from "./kit.js";

const STATUS_WORD: Record<CliCheck["status"], string> = {
  ready: "ready",
  "needs-update": "needs update",
  "not-set-up": "not set up",
  blocked: "blocked",
  "not-installed": "not installed",
};

interface Review {
  title: string;
  ids: string[];
  files: FixFile[];
  /** Optional setups that are off, each a yes/no the user can tick. Same questions as `conveno init`. */
  options: FixOption[];
  /** Ids of the options ticked. Default none. */
  accepted: string[];
  error?: string;
  scroll: number;
  busy: boolean;
}

/** `init:<cli>` ids with the ticked options for that CLI added. */
export function idsWithOptions(ids: string[], options: FixOption[], accepted: string[]): string[] {
  return ids.map((id) => {
    const cli = id.startsWith("init:") ? id.slice(5) : undefined;
    if (!cli) return id;
    return fixIdWith(
      cli,
      options.filter((o) => o.cli === cli && accepted.includes(o.id)).map((o) => o.id),
    );
  });
}

/** `init:<cli>` ids for the picked rows, or the row under the cursor. Pure, for tests. */
export function idsFor(
  clis: CliCheck[],
  picked: ReadonlySet<string>,
  cursorCli: string | undefined,
): { ids: string[]; skipped: string | undefined } {
  const wanted =
    picked.size > 0
      ? clis.filter((c) => picked.has(c.cli))
      : clis.filter((c) => c.cli === cursorCli);
  const ids = wanted
    .filter((c) => c.status !== "not-installed" && c.status !== "blocked")
    .map((c) => `init:${c.cli}`);
  if (ids.length > 0) return { ids, skipped: undefined };
  const first = wanted[0];
  if (!first) return { ids, skipped: "Nothing to set up here." };
  return {
    ids,
    skipped:
      first.status === "not-installed"
        ? `Install ${first.label} first, then press g.`
        : `${first.label} is blocked: ${first.note ?? "see the note"}.`,
  };
}

function HealthLine({ item, width }: { item: HealthItem; width: number }) {
  const { c } = useTheme();
  const m = useMarks();
  const mark =
    item.level === "ok"
      ? m.ok
      : item.level === "warn"
        ? m.warn
        : item.level === "error"
          ? m.error
          : m.info;
  const color =
    item.level === "ok"
      ? c.ok
      : item.level === "warn"
        ? c.warn
        : item.level === "error"
          ? c.error
          : c.quiet;
  return (
    <Box>
      <Text {...(color ? { color } : {})}>{`${mark} `}</Text>
      <Ell width={width - 2}>{item.text}</Ell>
    </Box>
  );
}

function ReviewBox({
  review,
  rows,
  width,
  active,
  onYes,
  onNo,
  onScroll,
}: {
  review: Review;
  rows: number;
  width: number;
  active: boolean;
  onYes(): void;
  onNo(): void;
  onScroll(delta: number): void;
}) {
  const { c } = useTheme();
  const body: { text: string; kind: "path" | "note" | "add" | "del" | "hunk" | "plain" }[] = [];
  for (const f of review.files) {
    body.push({
      text: `${f.path}${f.isNew ? "  (new file)" : f.deleted ? "  (deleted)" : ""}`,
      kind: "path",
    });
    body.push({ text: f.summary, kind: "note" });
    for (const l of f.lines) {
      body.push({
        text: l,
        kind: l.startsWith("@@")
          ? "hunk"
          : l.startsWith("+")
            ? "add"
            : l.startsWith("-")
              ? "del"
              : "plain",
      });
    }
    body.push({ text: "", kind: "plain" });
  }
  const room = Math.max(3, rows - 8);
  const start = Math.min(review.scroll, Math.max(0, body.length - room));
  const shown = body.map((l, id) => ({ ...l, id })).slice(start, start + room);
  const hidden = body.length - start - shown.length;
  const inner = width - 4;
  return (
    <Hit onWheel={(d) => onScroll(d < 0 ? -1 : 1)} isActive={active}>
      <Card accent={c.warn} width={width}>
        <Text bold>{review.title}</Text>
        {review.error ? (
          <Text
            {...(c.error ? { color: c.error } : {})}
          >{`We can't plan this: ${review.error}`}</Text>
        ) : review.files.length === 0 ? (
          <Text>Nothing to change. It is already how it should be.</Text>
        ) : (
          <Box flexDirection="column">
            {shown.map((l) => (
              <Ell
                key={l.id}
                width={inner}
                bold={l.kind === "path"}
                dim={l.kind === "note" || l.kind === "hunk"}
                color={l.kind === "add" ? c.ok : l.kind === "del" ? c.error : undefined}
              >
                {l.text === "" ? " " : l.text}
              </Ell>
            ))}
            {hidden > 0 ? <Text dimColor>{`… ${hidden} more lines (↑↓ to scroll)`}</Text> : null}
          </Box>
        )}
        {review.options.length > 0 ? <Text> </Text> : null}
        {review.options.map((o, i) => (
          <Ell key={o.id} width={inner}>
            {`${review.accepted.includes(o.id) ? "[x]" : "[ ]"} ${i + 1}  ${o.question}`}
          </Ell>
        ))}
        <Text> </Text>
        {review.busy ? (
          <Text>Working…</Text>
        ) : review.error || review.files.length === 0 ? (
          <Hit onClick={onNo} isActive={active}>
            <Text dimColor>Press n or Esc to close.</Text>
          </Hit>
        ) : (
          <Box>
            <Text bold>Apply? </Text>
            <Hit onClick={onYes} isActive={active}>
              <Text bold>y</Text>
            </Hit>
            <Text bold>/</Text>
            <Hit onClick={onNo} isActive={active}>
              <Text bold>n</Text>
            </Hit>
            <Text dimColor> We back up each file first.</Text>
          </Box>
        )}
      </Card>
    </Hit>
  );
}

export default function SetupScreen(props: ScreenProps) {
  const { state, actions, layout, rows, columns, active, setKeys, setCommands, toast, go } = props;
  const { c, ascii } = useTheme();
  const m = useMarks();
  const clis = state.setup?.clis ?? [];
  const health = state.setup?.health ?? [];
  const [cursor, setCursor] = useState(0);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [review, setReview] = useState<Review | undefined>();
  const [extras, setExtras] = useState<Extras>({ helpers: false });
  const mouse = useMouseControl();
  const mouseOn = mouse.enabled;
  const asked = useRef(false);

  const total = clis.length + 2;
  const at = Math.min(cursor, Math.max(0, total - 1));
  const onCli = at < clis.length ? clis[at] : undefined;
  const extraRow = at >= clis.length ? at - clis.length : -1;

  const loadExtras = useCallback(() => {
    actions
      .getExtras()
      .then(setExtras)
      .catch(() => undefined);
  }, [actions]);

  const refresh = useCallback(async () => {
    try {
      await actions.refreshSetup();
      loadExtras();
    } catch {
      toast("Could not check your CLIs. Try g again.", "error");
    }
  }, [actions, loadExtras, toast]);

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    if (!state.setup) void refresh();
    else loadExtras();
  }, [state.setup, refresh, loadExtras]);

  // The first time, when nothing is ready yet, start with every CLI that needs it ticked.
  const preset = useRef(false);
  useEffect(() => {
    if (preset.current || !state.setup || state.setup.clis.length === 0) return;
    preset.current = true;
    const all = state.setup.clis;
    if (all.some((x) => x.status === "ready")) return;
    setPicked(
      new Set(
        all
          .filter((x) => x.status === "not-set-up" || x.status === "needs-update")
          .map((x) => x.cli),
      ),
    );
  }, [state.setup]);

  const open = useCallback(
    async (ids: string[], title: string, options: FixOption[] = [], accepted: string[] = []) => {
      setReview({ title, ids, files: [], options, accepted, scroll: 0, busy: true });
      const files: FixFile[] = [];
      const found = new Map<string, FixOption>(options.map((o) => [o.id, o]));
      let error: string | undefined;
      for (const id of idsWithOptions(ids, options, accepted)) {
        const plan = await actions.planFix(id).catch((e: unknown) => ({
          files: [] as FixFile[],
          options: [] as FixOption[],
          error: e instanceof Error ? e.message : String(e),
        }));
        files.push(...plan.files);
        for (const o of plan.options ?? []) found.set(o.id, o);
        error ??= plan.error;
      }
      setReview({
        title,
        ids,
        files,
        options: [...found.values()],
        accepted,
        ...(error ? { error } : {}),
        scroll: 0,
        busy: false,
      });
    },
    [actions],
  );

  // Tick or untick option `n` (0-based) and plan again, so the diff shows what the answer changes.
  const toggleOption = useCallback(
    (n: number) => {
      if (!review || review.busy) return;
      const o = review.options[n];
      if (!o) return;
      const accepted = review.accepted.includes(o.id)
        ? review.accepted.filter((x) => x !== o.id)
        : [...review.accepted, o.id];
      void open(review.ids, review.title, review.options, accepted);
    },
    [review, open],
  );

  // `target` is a row that was clicked; without it, the row under the cursor.
  const setUp = useCallback(
    (target?: { cli?: CliCheck; extra?: number }) => {
      const row = target ? (target.extra ?? -1) : extraRow;
      const cur = target ? target.cli : onCli;
      if (row === 1) {
        if (mouse.forcedOff) {
          toast("The mouse is off because CONVENO_MOUSE=0 is set.", "warn");
          return;
        }
        if (!mouse.available) {
          toast("This terminal can't send mouse clicks.", "warn");
          return;
        }
        const next = !mouseOn;
        mouse.set(next);
        toast(next ? "Mouse is on." : "Mouse is off.", "ok");
        return;
      }
      if (row === 0) {
        const next = !extras.helpers;
        actions.setHelpers(next).then(
          () => {
            setExtras({ ...extras, helpers: next });
            toast(
              next ? "Workers may get the helpers when needed." : "Workers won't fetch helpers.",
              "ok",
            );
          },
          () => toast("Couldn't change that. Try again.", "error"),
        );
        return;
      }
      const { ids, skipped } = idsFor(clis, picked, cur?.cli);
      if (ids.length === 0) return toast(skipped ?? "Nothing to set up here.", "warn");
      const names = clis.filter((x) => ids.includes(`init:${x.cli}`)).map((x) => x.label);
      void open(ids, `Set up ${names.join(", ")}`);
    },
    [extraRow, onCli, extras, mouse, mouseOn, clis, picked, open, toast, actions],
  );

  const remove = useCallback(() => {
    if (!onCli) return toast("Pick a CLI in the list first.", "warn");
    if (onCli.status === "not-installed") return toast(`${onCli.label} is not installed.`, "warn");
    void open([`uninstall:${onCli.cli}`], `Remove Conveno from ${onCli.label}`);
  }, [onCli, open, toast]);

  const apply = useCallback(async () => {
    if (!review) return;
    setReview({ ...review, busy: true });
    try {
      for (const id of idsWithOptions(review.ids, review.options, review.accepted)) {
        await actions.applyFix(id);
      }
      toast("Done. Restart open sessions to pick it up.", "ok");
      setReview(undefined);
      setPicked(new Set());
      await refresh();
    } catch (e) {
      setReview(undefined);
      toast(e instanceof Error ? e.message : "That did not work.", "error");
    }
  }, [review, actions, toast, refresh]);

  useEffect(() => {
    if (review) {
      setKeys([
        { key: "y", label: "apply" },
        { key: "n", label: "cancel" },
        { key: "↑↓", label: "scroll" },
        ...(review.options.length > 0 ? [{ key: "1-9", label: "tick option" }] : []),
      ]);
    } else {
      setKeys([
        { key: "Space", label: "pick" },
        { key: m.enter, label: "set up · fix" },
        { key: "u", label: "remove" },
        { key: "g", label: "refresh" },
      ]);
    }
  }, [review, setKeys, m.enter]);

  useEffect(() => {
    setCommands([
      { id: "setup.refresh", label: "Check my CLIs again", key: "g", run: () => void refresh() },
      {
        id: "setup.all",
        label: "Set up every CLI that needs it",
        rank: 5,
        run: () => {
          const ids = clis
            .filter((x) => x.status === "needs-update" || x.status === "not-set-up")
            .map((x) => `init:${x.cli}`);
          if (ids.length === 0) return toast("Everything is already set up.", "ok");
          go("setup");
          void open(ids, "Set up every CLI that needs it");
        },
      },
    ]);
  }, [setCommands, refresh, clis, open, go, toast]);

  const togglePick = (x: CliCheck) => {
    const next = new Set(picked);
    if (next.has(x.cli)) next.delete(x.cli);
    else next.add(x.cli);
    setPicked(next);
  };
  const fixable = (x: CliCheck) => x.status === "needs-update" || x.status === "not-set-up";
  // Click a row: select it. Click the selected row (or double-click) runs it.
  const clickRow = (i: number, x: CliCheck, double: boolean) => {
    if (i === at || double) {
      setCursor(i);
      setUp({ cli: x });
    } else setCursor(i);
  };
  const scrollReview = (d: number) =>
    setReview((r) => (r && !r.busy ? { ...r, scroll: Math.max(0, r.scroll + d) } : r));
  const closeReview = () => setReview((r) => (r?.busy ? r : undefined));

  useInput(
    (input, key) => {
      if (review) {
        if (review.busy) return;
        if (key.upArrow) return setReview({ ...review, scroll: Math.max(0, review.scroll - 1) });
        if (key.downArrow) return setReview({ ...review, scroll: review.scroll + 1 });
        const closed = review.error || review.files.length === 0;
        if (/^[1-9]$/.test(input)) return toggleOption(Number(input) - 1);
        if (input === "n" || key.escape || (closed && (key.return || input === "y")))
          return setReview(undefined);
        if (input === "y" && !closed) void apply();
        return;
      }
      if (key.escape) return setPicked(new Set());
      if (key.upArrow) return setCursor(Math.max(0, at - 1));
      if (key.downArrow) return setCursor(Math.min(total - 1, at + 1));
      if (input === " ") {
        if (onCli) togglePick(onCli);
        else setUp();
        return;
      }
      if (key.return) return setUp();
      if (input === "u") return remove();
      if (input === "g") return void refresh();
    },
    { isActive: active },
  );

  const wide = layout === "wide";
  const split = splitWidths(columns, wide, { panelW: 44, maxMain: 110 });
  const sideWidth = paneInner(split.panelW);
  const mainWidth = wide ? split.mainW - 2 : Math.min(columns, 110);
  const listHeight = Math.max(3, rows - 11);
  // Marker 2, checkbox 4, chip, name (the longest plus one), status, then the note.
  const longestLabel = clis.reduce((n, x) => Math.max(n, [...x.label].length), 0);
  const labelW = Math.max(12, Math.min(24, longestLabel + 1));
  const statusW = 13;
  const noteW = Math.max(0, mainWidth - (2 + 4 + (CHIP_WIDTH + 1) + (labelW + 2) + (statusW + 2)));

  const colourOf = (s: CliCheck["status"]): string | undefined =>
    s === "ready"
      ? c.ok
      : s === "needs-update" || s === "not-set-up"
        ? c.warn
        : s === "blocked"
          ? c.error
          : c.quiet;

  const cliRows = useMemo(() => clis, [clis]);

  if (review) {
    const closed = review.error || review.files.length === 0;
    return (
      <ReviewBox
        review={review}
        rows={rows}
        width={Math.min(columns - 2, 100)}
        active={active}
        onYes={() => (closed ? closeReview() : void apply())}
        onNo={closeReview}
        onScroll={scrollReview}
      />
    );
  }

  const box = (on: boolean) => (on ? "[x]" : "[ ]");
  const cursorMark = (on: boolean) => (on ? m.cursor : " ");

  return (
    <Box flexDirection="row" height={rows}>
      <Box flexDirection="column" width={wide ? split.mainW : mainWidth} flexShrink={0}>
        <Label>Your CLIs</Label>
        {!state.setup ? (
          <Text dimColor>Looking for your CLIs{m.ellipsis}</Text>
        ) : cliRows.length === 0 ? (
          <Text dimColor>No supported CLI found. Install one, then press g.</Text>
        ) : (
          <>
            <HeaderRow
              width={mainWidth}
              cols={[
                { w: 6, text: "", gap: 0 },
                { w: CHIP_WIDTH + 1, text: "", gap: 0 },
                { w: labelW + 2, text: "CLI" },
                { w: statusW + 2, text: "Status" },
                { w: noteW, text: noteW > 4 ? "Note" : "", gap: 0 },
              ]}
            />
            <Hit
              flexDirection="column"
              onWheel={(d) => setCursor(Math.max(0, Math.min(total - 1, at + (d < 0 ? -1 : 1))))}
              isActive={active}
            >
              <ScrollList
                items={cliRows}
                selected={Math.min(at, cliRows.length - 1)}
                height={listHeight}
                keyOf={(x) => x.cli}
                renderItem={(x, sel, i) => {
                  const off = x.status === "not-installed";
                  return (
                    <Hit onClick={(e) => clickRow(i, x, e.double)} isActive={active}>
                      <Row width={mainWidth} selected={sel && at < clis.length}>
                        <Cell w={2} gap={0} color={c.entry}>
                          {cursorMark(sel && at < clis.length)}
                        </Cell>
                        <Hit
                          onClick={() => {
                            setCursor(i);
                            togglePick(x);
                          }}
                          isActive={active}
                        >
                          <Cell w={4} gap={0}>
                            {`${box(picked.has(x.cli))} `}
                          </Cell>
                        </Hit>
                        <Box width={CHIP_WIDTH + 1} flexShrink={0}>
                          <Chip cli={x.cli} dim={off} />
                        </Box>
                        <Cell w={labelW + 2} bold={sel} dim={off}>
                          {x.label}
                        </Cell>
                        <Hit
                          onClick={() => {
                            setCursor(i);
                            if (fixable(x)) setUp({ cli: x });
                          }}
                          isActive={active}
                        >
                          <Cell w={statusW + 2} color={colourOf(x.status)} dim={off}>
                            {STATUS_WORD[x.status]}
                          </Cell>
                        </Hit>
                        {noteW > 4 ? (
                          <Cell w={noteW} gap={0} color={c.quiet} dim={!c.quiet}>
                            {plain(x.note ?? (x.version ? x.version : ""), ascii)}
                          </Cell>
                        ) : null}
                      </Row>
                    </Hit>
                  );
                }}
              />
            </Hit>
          </>
        )}
        <Text> </Text>
        <Label>Extras</Label>
        <Hit
          onClick={() => {
            setCursor(clis.length);
            setUp({ extra: 0 });
          }}
          isActive={active}
        >
          <Text>{`${cursorMark(extraRow === 0)} ${box(extras.helpers)} Get the Claude and Codex helpers when needed`}</Text>
        </Hit>
        <Hit
          onClick={() => {
            setCursor(clis.length + 1);
            setUp({ extra: 1 });
          }}
          isActive={active}
        >
          <Text>{`${cursorMark(extraRow === 1)} ${box(mouseOn)} Click and scroll with the mouse`}</Text>
        </Hit>
        {!wide && health.length > 0 && rows >= 22 ? (
          <Box flexDirection="column" marginTop={1}>
            <Label>Checkup</Label>
            {health.slice(0, 4).map((h) => (
              <HealthLine key={h.text} item={h} width={mainWidth} />
            ))}
          </Box>
        ) : null}
        <Text> </Text>
        <Text dimColor>You see every change before it happens. We back up each file first.</Text>
      </Box>
      {wide ? (
        <Pane width={split.panelW} height={rows}>
          <Label>Checkup</Label>
          {health.length === 0 ? <Text dimColor>Checking{m.ellipsis}</Text> : null}
          {health.map((h) => (
            <HealthLine key={h.text} item={h} width={sideWidth} />
          ))}
          {health.some((h) => h.fixId) ? (
            <Text dimColor>{`Press ${m.enter} on a CLI to fix it.`}</Text>
          ) : null}
        </Pane>
      ) : null}
    </Box>
  );
}
