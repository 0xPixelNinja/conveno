/**
 * Which layer gets the keys. While a dialog is open only the top dialog is active; the screen
 * under it and the dialogs below it are not. Use `useKeys` instead of Ink's `useInput` in screens
 * and kit pieces, so they go quiet by themselves when a dialog opens over them.
 */

import { type Key, useInput } from "ink";
import { createContext, useContext } from "react";

export const LayerContext = createContext(true);

/** False while a dialog is open above this part of the tree. */
export const useLayerActive = (): boolean => useContext(LayerContext);

/** `useInput` that is off while a dialog is open above it. */
export function useKeys(
  handler: (input: string, key: Key) => void,
  opts: { isActive?: boolean } = {},
): void {
  const layer = useLayerActive();
  useInput(handler, { isActive: (opts.isActive ?? true) && layer });
}
