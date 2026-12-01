import type { ComponentType } from "react";
import type { ScreenId, ScreenProps } from "../contract.js";
import * as devices from "./devices.js";
import * as news from "./new.js";
import * as sessions from "./sessions.js";
import * as setup from "./setup.js";
import * as you from "./you.js";

type Screen = ComponentType<ScreenProps>;
type Mod = { default?: Screen } & Record<string, unknown>;

/** A screen file exports its component as `default` or as `<Name>Screen`. */
const pick = (m: unknown, name: string): Screen => {
  const mod = m as Mod;
  return (mod.default ?? mod[`${name}Screen`]) as Screen;
};

export const SCREEN_COMPONENTS: Record<ScreenId, Screen> = {
  sessions: pick(sessions, "Sessions"),
  you: pick(you, "You"),
  new: pick(news, "New"),
  devices: pick(devices, "Devices"),
  setup: pick(setup, "Setup"),
};
