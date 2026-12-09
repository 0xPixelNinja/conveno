import type { Session } from "@conveno/protocol";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { AppState, HelperAnswer, Store } from "../contract.js";

/** The store's state, re-read whenever it changes. */
export function useStoreState(store: Store): AppState {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}

/**
 * A helper's last answer, read again when it changes or goes idle. Undefined for a session that is
 * not a helper, or while it has not answered.
 */
export function useHelperAnswer(store: Store, s: Session | undefined): HelperAnswer | undefined {
  const [answer, setAnswer] = useState<HelperAnswer | undefined>();
  const id = s?.helper ? s.id : undefined;
  const status = s?.status;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `status` only says when to read again
  useEffect(() => {
    setAnswer(undefined);
    if (!id) return;
    let live = true;
    store.actions.lastAnswer(id).then(
      (a) => {
        if (live) setAnswer(a);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [store, id, status]);
  return answer;
}
