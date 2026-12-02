/** "Worker access": what background workers may do, how long a question waits, and what then. */
import { Text, useInput } from "ink";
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
} from "../../worker-access.js";
import type { AppActions } from "../contract.js";
import { Choices, Frame } from "../kit/index.js";
import { useKit } from "../kit/util.js";

export interface WorkerAccessProps {
  actions: Pick<AppActions, "getWorkerAccess" | "setWorkerAccess">;
  onBack(): void;
  /** Called after the choice is saved, with it. */
  onSaved(choice: WorkerAccessChoice): void;
  onFailed(e: unknown): void;
}

/** One question: a list that starts on `current`, tracks its own focus, and answers on enter. */
function Pick<T extends string>({
  items,
  current,
  onPick,
}: {
  items: { id: T; label: string; hint?: string }[];
  current: T;
  onPick(id: T): void;
}) {
  const [value, setValue] = useState<T>(current);
  const [focus, setFocus] = useState(
    Math.max(
      0,
      items.findIndex((i) => i.id === current),
    ),
  );
  const known = (v: string | undefined): T => items.find((i) => i.id === v)?.id ?? value;
  return (
    <Choices
      items={items}
      value={[value]}
      onChange={(v) => setValue(known(v[0]))}
      onSubmit={(v) => onPick(known(v[0]))}
      focusIndex={focus}
      onFocusChange={setFocus}
    />
  );
}

type Phase = "access" | "wait" | "unanswered";

const KEYS = [
  { k: "↑↓", label: "move" },
  { k: "enter", label: "choose" },
  { k: "esc", label: "back" },
];

export function WorkerAccessScreen({ actions, onBack, onSaved, onFailed }: WorkerAccessProps) {
  const k = useKit();
  const [phase, setPhase] = useState<Phase>("access");
  const [access, setAccess] = useState<WorkerAccess>("edit");
  const [waitSec, setWaitSec] = useState<WorkerAskTimeout>(120);
  const [unanswered, setUnanswered] = useState<WorkerUnanswered>("deny");
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let live = true;
    void actions
      .getWorkerAccess()
      .then((c) => {
        if (!live) return;
        setAccess(c.access);
        setWaitSec(c.waitSec);
        setUnanswered(c.unanswered);
      })
      .catch(() => undefined)
      .finally(() => {
        if (live) setLoaded(true);
      });
    return () => {
      live = false;
    };
  }, [actions]);

  useInput((_input, key) => {
    if (!key.escape) return;
    if (phase === "unanswered") setPhase("wait");
    else if (phase === "wait") setPhase("access");
    else onBack();
  });

  const save = (choice: WorkerAccessChoice): void => {
    void actions.setWorkerAccess(choice).then(() => onSaved(choice), onFailed);
  };

  if (!loaded) {
    return (
      <Frame keys={[{ k: "esc", label: "back" }]}>
        <Text {...k.quiet}>Reading your choice…</Text>
      </Frame>
    );
  }
  if (phase === "access") {
    return (
      <Frame title="What may background workers do?" keys={KEYS}>
        <Pick
          key="access"
          items={WORKER_ACCESS.map((id) => ({
            id,
            label: ACCESS_TEXT[id].label,
            hint: ACCESS_TEXT[id].hint,
          }))}
          current={access}
          onPick={(next) => {
            setAccess(next);
            // Full access asks nothing, so there is nothing to wait for.
            if (next === "full") save({ access: next, unanswered, waitSec });
            else setPhase("wait");
          }}
        />
      </Frame>
    );
  }
  if (phase === "wait") {
    return (
      <Frame
        title="Wait for an answer"
        subtitle="Asked requests go to the session that started the worker."
        keys={KEYS}
      >
        <Pick
          key="wait"
          items={WORKER_ASK_TIMEOUT_CHOICES.map((sec) => ({
            id: String(sec),
            label: waitText(sec),
          }))}
          current={String(waitSec)}
          onPick={(id) => {
            setWaitSec(WORKER_ASK_TIMEOUT_CHOICES.find((s) => String(s) === id) ?? waitSec);
            setPhase("unanswered");
          }}
        />
      </Frame>
    );
  }
  return (
    <Frame title={`If nobody answers in ${waitText(waitSec)}`} keys={KEYS}>
      <Pick
        key="unanswered"
        items={WORKER_UNANSWERED.map((id) => ({
          id,
          label: UNANSWERED_TEXT[id].label,
          hint: UNANSWERED_TEXT[id].hint,
        }))}
        current={unanswered}
        onPick={(next) => {
          setUnanswered(next);
          save({ access, unanswered: next, waitSec });
        }}
      />
    </Frame>
  );
}
