/** The switchboard: the lead on the left, the others on the right, wires between them. */
import type { Session } from "@conveno/protocol";
import { Box, type DOMElement, Text } from "ink";
import { useRef } from "react";
import type { MessageEvent } from "../contract.js";
import { Bus, type BusNode, busPath, Panel, useTravel } from "../kit/index.js";
import { strong, tint, useKit } from "../kit/util.js";
import { sessionTool, shortName } from "../names.js";
import { cut, useClick } from "../ui.js";
import { type BoardLayout, CARD_H } from "./layout.js";
import { stateLine, stateWord } from "./util.js";

export interface CardProps {
  session: Session;
  lead?: boolean;
  selected: boolean;
  width: number;
  onSelect(): void;
}

/** One session: its tool, its name, and what it is doing. */
export function Card({ session, lead, selected, width, onSelect }: CardProps) {
  const k = useKit();
  const ref = useRef<DOMElement>(null);
  useClick(ref, onSelect);
  const inner = Math.max(4, width - 4);
  const word = stateWord(session);
  const stateColour =
    word === "working" ? tint(k.c.ok) : word === "idle" ? k.quiet : tint(k.c.ink ?? k.c.quiet);
  const marker = k.ascii ? "*" : "◆";
  const tool = cut(sessionTool(session), inner - 2, k.ascii);
  // The worker's model, quiet after the tool name, in whatever room the name leaves.
  const room = inner - 2 - [...tool].length - 3;
  const model = session.model && room >= 4 ? cut(session.model, room, k.ascii) : "";
  return (
    <Box ref={ref}>
      <Panel width={width} accent={selected}>
        <Text wrap="truncate">
          {lead ? <Text {...tint(k.c.entry)}>{`${marker} `}</Text> : <Text>{"  "}</Text>}
          <Text {...strong(k)} {...k.ink}>
            {tool}
          </Text>
          {model ? <Text {...k.quiet}>{` ${k.ascii ? "-" : "·"} ${model}`}</Text> : null}
        </Text>
        <Text wrap="truncate" {...k.quiet}>
          {`  ${cut(shortName(session.name), inner - 2, k.ascii)}`}
        </Text>
        <Text wrap="truncate" {...stateColour}>
          {`  ${cut(stateLine(session), inner - 2, k.ascii)}`}
        </Text>
      </Panel>
    </Box>
  );
}

export interface BoardProps {
  layout: BoardLayout;
  lead?: Session | undefined;
  /** Every session but the lead, in order. */
  others: Session[];
  selected: string | undefined;
  message: MessageEvent | undefined;
  onSelect(id: string): void;
}

/** "2 above · 3 more", the line under a list that does not fit. */
export function moreLine(above: number, below: number): string {
  return [above > 0 ? `${above} above` : "", below > 0 ? `+${below} more` : ""]
    .filter(Boolean)
    .join(" · ");
}

export function Board({ layout, lead, others, selected, message, onSelect }: BoardProps) {
  const k = useKit();
  const visible = others.slice(layout.start, layout.start + layout.shown);

  // A message runs from its sender to its recipient along the wires.
  const nodeOf = (id: string | undefined): BusNode | undefined => {
    if (!id) return undefined;
    if (lead && id === lead.id) return "lead";
    const i = visible.findIndex((s) => s.id === id);
    return i >= 0 ? i : undefined;
  };
  const from = nodeOf(message?.from);
  const to = nodeOf(message?.to);
  const path =
    layout.bus && from !== undefined && to !== undefined ? busPath(layout.bus, from, to) : [];
  const at = useTravel(message?.id, path.length);
  const dot = at !== null ? (path[at] ?? null) : null;

  const cards = visible.map((s) => (
    <Card
      key={s.id}
      session={s}
      selected={s.id === selected}
      width={layout.cardW}
      onSelect={() => onSelect(s.id)}
    />
  ));
  const more = layout.indicator ? (
    <Text wrap="truncate" {...k.quiet}>
      {` ${moreLine(layout.above, layout.below)}`}
    </Text>
  ) : null;
  const leadCard = lead ? (
    <Card
      session={lead}
      lead
      selected={lead.id === selected}
      width={layout.cardW}
      onSelect={() => onSelect(lead.id)}
    />
  ) : null;

  if (!lead) {
    return (
      <Box flexDirection="column">
        {cards}
        {more}
      </Box>
    );
  }
  if (layout.mode === "full") {
    return (
      <Box>
        <Box flexDirection="column" width={layout.cardW} marginTop={layout.leadY} flexShrink={0}>
          {leadCard}
        </Box>
        {layout.bus ? (
          <Box flexShrink={0}>
            <Bus {...layout.bus} dot={dot} />
          </Box>
        ) : null}
        <Box flexDirection="column" flexShrink={0}>
          {cards}
          {more}
        </Box>
      </Box>
    );
  }
  return (
    <Box flexDirection="column">
      {leadCard}
      {layout.bus ? (
        <Box>
          <Box width={layout.gutter} flexShrink={0}>
            <Bus {...layout.bus} dot={dot} />
          </Box>
          <Box flexDirection="column" flexShrink={0}>
            <Box height={1} />
            {cards}
            {more}
          </Box>
        </Box>
      ) : null}
    </Box>
  );
}

export { CARD_H };
