/** "Helper access": what background helpers may do, how long a question waits, and what then. */
import { Box } from "ink";
import { useEffect, useState } from "react";
import {
  ACCESS_TEXT,
  UNANSWERED_TEXT,
  WORKER_ACCESS,
  WORKER_ASK_TIMEOUT_CHOICES,
  WORKER_UNANSWERED,
  type WorkerAccess,
  type WorkerAccessChoice,
  type WorkerAskTimeout,
  type WorkerUnanswered,
  waitText,
} from "../../helper-access.js";
import type { AppActions } from "../contract.js";
import { useKeys } from "../kit/index.js";
import { Keys, Lead, type ListRow, PickList, Quiet, useRoom } from "./parts.js";

export interface WorkerAccessProps {
  actions: Pick<
    AppActions,
    "getWorkerAccess" | "setWorkerAccess" | "getLeadAnswers" | "setLeadAnswers"
  >;
  onBack(): void;
  /** Called after the choice is saved, with it. */
  onSaved(choice: WorkerAccessChoice): void;
  onFailed(e: unknown): void;
}

/** Id of the row that switches the lead answering for helpers. */
const LEAD_ROW = "lead-answers";

type Phase = "access" | "wait" | "unanswered";

/** What each step asks, its rows, and the row it starts on. */
interface Step {
  lead: string;
  sub?: string;
  rows: ListRow[];
  current: string;
  pick(id: string): void;
}

export function WorkerAccessScreen({ actions, onBack, onSaved, onFailed }: WorkerAccessProps) {
  const room = useRoom();
  const [phase, setPhase] = useState<Phase>("access");
  const [access, setAccess] = useState<WorkerAccess>("edit");
  const [focus, setFocus] = useState(() => Math.max(0, WORKER_ACCESS.indexOf("edit")));
  const [waitSec, setWaitSec] = useState<WorkerAskTimeout>(120);
  const [unanswered, setUnanswered] = useState<WorkerUnanswered>("deny");
  const [loaded, setLoaded] = useState(false);
  const [leadAnswers, setLeadAnswers] = useState(false);

  useEffect(() => {
    let live = true;
    void actions
      .getWorkerAccess()
      .then((c) => {
        if (!live) return;
        setAccess(c.access);
        setFocus(Math.max(0, WORKER_ACCESS.indexOf(c.access)));
        setWaitSec(c.waitSec);
        setUnanswered(c.unanswered);
      })
      .catch(() => undefined)
      .then(() => actions.getLeadAnswers())
      .then((on) => {
        if (live) setLeadAnswers(on);
      })
      .catch(() => undefined)
      .finally(() => {
        if (live) setLoaded(true);
      });
    return () => {
      live = false;
    };
  }, [actions]);

  const back = (): void => {
    if (phase === "unanswered") go("wait");
    else if (phase === "wait") go("access");
    else onBack();
  };
  useKeys((_input, key) => {
    if (key.escape) back();
  });

  const save = (choice: WorkerAccessChoice): void => {
    void actions.setWorkerAccess(choice).then(() => onSaved(choice), onFailed);
  };

  /** The lead's switch sits under the levels: enter turns it on or off and saves it. */
  const toggleLead = (): void => {
    const next = !leadAnswers;
    setLeadAnswers(next);
    actions.setLeadAnswers(next).catch((e: unknown) => {
      setLeadAnswers(!next);
      onFailed(e);
    });
  };

  const steps: Record<Phase, Step> = {
    access: {
      lead: "What may background helpers do?",
      rows: [
        ...WORKER_ACCESS.map((id) => ({
          id,
          label: ACCESS_TEXT[id].label,
          hint: ACCESS_TEXT[id].hint,
        })),
        {
          id: LEAD_ROW,
          label: "Let the lead answer too",
          hint: leadAnswers ? "on: the lead can answer for you" : "off: only you answer",
          note: leadAnswers ? "on" : "off",
        },
      ],
      current: access,
      pick: (id) => {
        if (id === LEAD_ROW) return toggleLead();
        const next = WORKER_ACCESS.find((a) => a === id) ?? access;
        setAccess(next);
        // Full access asks nothing, so there is nothing to wait for.
        if (next === "full") save({ access: next, unanswered, waitSec });
        else go("wait");
      },
    },
    wait: {
      lead: "Wait for an answer",
      sub: "Questions show on Conveno's screen and in the lead's window. Only you answer them.",
      rows: WORKER_ASK_TIMEOUT_CHOICES.map((sec) => ({
        id: String(sec),
        label: sec === 0 ? "Until I answer" : waitText(sec),
        ...(sec === 0 ? { hint: "Waits until you answer" } : {}),
      })),
      current: String(waitSec),
      pick: (id) => {
        const next = WORKER_ASK_TIMEOUT_CHOICES.find((s) => String(s) === id) ?? waitSec;
        setWaitSec(next);
        // A request that waits for you is never left unanswered, so there is nothing more to ask.
        if (next === 0) save({ access, unanswered, waitSec: next });
        else go("unanswered");
      },
    },
    unanswered: {
      lead: `If nobody answers in ${waitText(waitSec)}`,
      rows: WORKER_UNANSWERED.map((id) => ({
        id,
        label: UNANSWERED_TEXT[id].label,
        hint: UNANSWERED_TEXT[id].hint,
      })),
      current: unanswered,
      pick: (id) => {
        const next = WORKER_UNANSWERED.find((u) => u === id) ?? unanswered;
        setUnanswered(next);
        save({ access, unanswered: next, waitSec });
      },
    },
  };

  /** Show a step, starting on its saved row. */
  function go(next: Phase): void {
    const s = steps[next];
    setFocus(
      Math.max(
        0,
        s.rows.findIndex((r) => r.id === s.current),
      ),
    );
    setPhase(next);
  }

  const esc = { k: "esc", label: "back", run: back };
  if (!loaded) {
    return (
      <Box flexDirection="column" width={room.width}>
        <Quiet>Reading your choice…</Quiet>
        <Keys keys={[esc]} width={room.width} />
      </Box>
    );
  }
  const step = steps[phase];
  const at = Math.min(focus, step.rows.length - 1);
  const choose = (i: number): void => {
    const row = step.rows[i];
    if (row) step.pick(row.id);
  };
  return (
    <Box flexDirection="column" width={room.width}>
      <Lead>{step.lead}</Lead>
      {step.sub ? <Quiet>{step.sub}</Quiet> : null}
      <Box marginTop={1}>
        <PickList
          key={phase}
          rows={step.rows}
          selected={at}
          width={room.width}
          height={Math.max(1, room.height - (step.sub ? 5 : 4))}
          onSelect={setFocus}
          onActivate={choose}
        />
      </Box>
      <Keys
        keys={[
          { k: "↑↓", label: "move" },
          { k: "enter", label: "choose", run: () => choose(at) },
          esc,
        ]}
        width={room.width}
      />
    </Box>
  );
}
