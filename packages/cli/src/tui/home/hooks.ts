import { useSyncExternalStore } from "react";
import type { AppState, Store } from "../contract.js";

/** The store's state, re-read whenever it changes. */
export function useStoreState(store: Store): AppState {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
