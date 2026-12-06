/** "Your tools" (menu and `c`): what Conveno found, tool by tool, with a fix for each thing that needs one. */
import { Box } from "ink";
import { useEffect, useRef, useState } from "react";
import type { AppActions, Checkup, CheckupLine } from "../contract.js";
import { Spinner, useKeys } from "../kit/index.js";
import { useKit } from "../kit/util.js";
import { Keys, type ListRow, PickList, Quiet, useRoom } from "./parts.js";
import type { Problem } from "./util.js";
import { reasonOf } from "./util.js";

export interface CheckupProps {
  actions: Pick<AppActions, "getCheckup">;
  /** Fix these. Call `after` when the fix screen closes, so the check reads again. */
  onFix(problems: Problem[], after: () => void): void;
  /** Run the setup flow again. */
  onSetUp(): void;
  onBack(): void;
}

/** One row of the list: a heading for a tool, or a line under it. */
interface Row extends ListRow {
  line?: CheckupLine;
  /** The tool this line belongs to. */
  group: string;
}

export function CheckupScreen({ actions, onFix, onSetUp, onBack }: CheckupProps) {
  const k = useKit();
  const room = useRoom();
  const [data, setData] = useState<Checkup | undefined>();
  const [failed, setFailed] = useState<string | undefined>();
  const [focus, setFocus] = useState(0);
  const [round, setRound] = useState(0);
  const started = useRef(0);

  useEffect(() => {
    let live = true;
    started.current = round;
    void actions.getCheckup().then(
      (d) => {
        if (!live) return;
        setData(d);
        setFailed(undefined);
        // Start on the first thing that needs a fix.
        const first = rowsOf(d, k.ascii).findIndex((r) => r.line?.fixId);
        setFocus(Math.max(0, first));
      },
      (e: unknown) => {
        if (live) setFailed(reasonOf(e, "Couldn't check your setup."));
      },
    );
    return () => {
      live = false;
    };
  }, [actions, round, k.ascii]);

  const rows = data ? rowsOf(data, k.ascii) : [];
  const fixable = rows.flatMap((r) =>
    r.line?.fixId ? [{ fixId: r.line.fixId, label: r.group }] : [],
  );
  const again = (): void => {
    setData(undefined);
    setRound((n) => n + 1);
  };
  const fix = (list: Problem[]): void => {
    if (list.length > 0) onFix(list, again);
  };
  const choose = (i: number): void => {
    const line = rows[i]?.line;
    if (line?.fixId) fix([{ fixId: line.fixId, label: rows[i]?.group ?? "" }]);
  };

  useKeys((input, key) => {
    if (key.escape) onBack();
    else if (input === "f") fix(fixable);
    else if (input === "r") again();
    else if (input === "s") onSetUp();
  });

  const esc = { k: "esc", label: "back", run: onBack };
  const setUp = { k: "s", label: "set up again", run: onSetUp };
  if (failed) {
    return (
      <Box flexDirection="column" width={room.width}>
        <Quiet>{failed}</Quiet>
        <Keys keys={[{ k: "r", label: "try again", run: again }, setUp, esc]} width={room.width} />
      </Box>
    );
  }
  if (!data) {
    return (
      <Box flexDirection="column" width={room.width}>
        <Spinner label="Checking your tools…" />
        <Keys keys={[esc]} width={room.width} />
      </Box>
    );
  }
  const problems = rows.filter((r) => r.line && r.line.level !== "ok" && r.line.level !== "info");
  return (
    <Box flexDirection="column" width={room.width}>
      <Quiet>
        {problems.length === 0
          ? "Everything looks fine."
          : `${problems.length} ${problems.length === 1 ? "thing needs" : "things need"} a look.`}
      </Quiet>
      <Box marginTop={1}>
        <PickList
          rows={rows}
          selected={focus}
          width={room.width}
          height={Math.max(1, room.height - 5)}
          onSelect={setFocus}
          onActivate={choose}
          vim={false}
        />
      </Box>
      <Keys
        keys={[
          { k: "↑↓", label: "move" },
          ...(fixable.length > 0
            ? [
                { k: "enter", label: "fix this", run: () => choose(focus) },
                { k: "f", label: "fix all", run: () => fix(fixable) },
              ]
            : []),
          { k: "r", label: "check again", run: again },
          setUp,
          esc,
        ]}
        width={room.width}
      />
    </Box>
  );
}

const MARK = {
  unicode: { ok: "✓", warn: "▲", error: "✗", info: "·" },
  ascii: { ok: "+", warn: "!", error: "x", info: "-" },
} as const;

/** The list: each group's title, then its lines. */
export function rowsOf(data: Checkup, ascii: boolean): Row[] {
  const mark = ascii ? MARK.ascii : MARK.unicode;
  return data.groups.flatMap((g) => [
    {
      id: `g:${g.title}`,
      group: g.title,
      label: g.title,
      ...(g.note ? { note: g.note } : {}),
    },
    ...g.lines.map(
      (line, i): Row => ({
        id: `l:${g.title}:${i}`,
        group: g.title,
        line,
        label: `  ${mark[line.level]} ${line.text}`,
        ...(line.fixId ? { note: "fix" } : {}),
      }),
    ),
  ]);
}
