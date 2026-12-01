import { createContext, useContext } from "react";

/** The width of the column a `Frame` draws. Components use it when no `width` is given. */
export const WidthContext = createContext<number | undefined>(undefined);

export const useFrameWidth = (fallback = 60): number => useContext(WidthContext) ?? fallback;
