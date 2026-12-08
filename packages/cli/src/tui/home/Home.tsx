/**
 * The home screen: a header bar, your sessions in one table (needs-you first, helpers under the
 * session that started them), the activity under it, and the detail of the selected session
 * docked on the right in wide windows (space opens it as a dialog otherwise). Menus,
 * questions and the other screens open as dialogs over it.
 */
import { SPAWN_TABLE } from "@conveno/core";
import { SESSION_NAME_PATTERN, type Session } from "@conveno/protocol";
import { Box, Text, useInput } from "ink";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Store } from "../contract.js";
import {
  boxInner,
  breakpointOf,
  type ChoiceItem,
  DialogConfirm,
  DialogPrompt,
  DialogSelect,
  type DialogSize,
  detailDocked,
  dialogBox,
  HeaderBar,
  type HeaderCount,
  KeyBar,
  type KeyHint,
  Table,
  TitledBox,
  TOO_NARROW,
  TOO_SHORT,
  Toast,
  type ToastTone,
  toastRows,
  useDialog,
  useKeys,
  useViewport,
  wrapRows,
} from "../kit/index.js";
import { useLive } from "../kit/live.js";
import { strong, tint, useKit } from "../kit/util.js";
import { sessionLabel, sessionTitle, shortName } from "../names.js";
import { cut } from "../ui.js";
import { WorkerAccessScreen } from "./access.js";
import { AccountScreen } from "./account.js";
import { ActivityDialog } from "./activity-dialog.js";
import { CheckupScreen } from "./checkup.js";
import { ComputersScreen } from "./computers.js";
import type { HomeDeps } from "./deps.js";
import { FixScreen } from "./fix.js";
import { HelperDownloadsScreen } from "./helpers.js";
import { useStoreState } from "./hooks.js";
import { layoutHome, minHomeRows, sessionRows } from "./layout.js";
import { LimitsScreen } from "./limits.js";
import { HELPER_SETTINGS, KEY_ITEMS, menuItems } from "./menu.js";
import { WorkerModelsScreen } from "./models.js";
import { NeedDialog } from "./need-dialog.js";
import { PeekDialog } from "./peek-dialog.js";
import { ActivityList, DetailBody, FLASH_MS, type Flash, sessionColumns } from "./sessions.js";
import { type HelperTool, StartHelperScreen } from "./start.js";
import { UninstallScreen } from "./uninstall.js";
import { UpdateScreen } from "./update.js";
import {
  awayFor,
  clock,
  isClosed,
  LEAD_AWAY_MS,
  leadBadge,
  limitBannerText,
  needsYou,
  problemLine,
  problemsOf,
  reasonOf,
  stateText,
  swapText,
  wasDenied,
} from "./util.js";

export interface HomeProps {
  store: Store;
  deps: HomeDeps;
  /** A fixed size, for tests and the preview. Otherwise the terminal's. */
  size?: { columns: number; rows: number };
  /** Open the tool picker. */
  onSetup(): void;
  /** Close the app, with a last line to print after the screen is gone. */
  onQuit(farewell?: string): void;
}

export function Home({ store, deps, size, onSetup, onQuit }: HomeProps) {
  const k = useKit();
  const state = useStoreState(store);
  const view = useViewport();
  const dialog = useDialog();
  const columns = size?.columns ?? view.columns;
  const rows = size?.rows ?? view.rows;
  const breakpoint = breakpointOf(columns);
  const docked = detailDocked(breakpoint);
  const { actions } = store;

  const [selId, setSelId] = useState<string | undefined>();
  const [toast, setToast] = useState<{ text: string; tone: ToastTone; n: number } | undefined>();
  const [flash, setFlash] = useState<Flash | undefined>();
  const toasts = useRef(0);
  // The lead the person chose to keep waiting for, by id and the time it went away.
  const [waiting, setWaiting] = useState<string | undefined>();
  const [, setTick] = useState(0);

  const say = (text: string, tone: ToastTone = "ok"): void => {
    toasts.current += 1;
    setToast({ text, tone, n: toasts.current });
  };

  // A message between two sessions: an arrow on the sender's row and the recipient's, briefly.
  const message = state.lastMessage;
  useEffect(() => {
    if (!message) return;
    setFlash({ id: message.id, from: message.from, to: message.to });
    const t = setTimeout(() => setFlash((f) => (f?.id === message.id ? undefined : f)), FLASH_MS);
    return () => clearTimeout(t);
  }, [message]);

  // One toast for each swap of the lead, saying what moved.
  const swap = state.swap;
  const seenSwap = useRef(swap?.n);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `say` is only the toast setter
  useEffect(() => {
    if (!swap || swap.n === seenSwap.current) return;
    seenSwap.current = swap.n;
    say(swapText(swap));
  }, [swap]);

  const all = state.sessions;
  const nowMs = store.now?.() ?? Date.now();
  const tableRows = sessionRows(all);
  const ordered = tableRows.flatMap((r) => (r.kind === "session" ? [r.session] : []));
  const sel = ordered.find((s) => s.id === selId) ?? ordered[0];
  const liveSel = useLive(sel?.id);
  const problems = problemsOf(state.setup);
  const lead = all.find((s) => s.isOrchestrator);
  // The banner shows once the lead has been away or closed for 2 minutes, until it is dismissed.
  const leadSince = lead ? awayFor(lead) : undefined;
  const leadKey = lead && leadSince !== undefined ? `${lead.id}:${leadSince}` : undefined;
  const bannerOn = leadKey !== undefined && nowMs - (leadSince ?? 0) >= LEAD_AWAY_MS;
  const banner = bannerOn && waiting !== leadKey;
  // While the lead is away the screen looks again every few seconds, so the banner shows on time.
  useEffect(() => {
    if (leadKey === undefined) return;
    const t = setInterval(() => setTick((n) => n + 1), 5_000);
    return () => clearInterval(t);
  }, [leadKey]);

  /* ---------- dialogs ---------- */

  const open = (node: ReactNode, title: string, sz: DialogSize = "large"): void =>
    dialog.push(node, { title, size: sz, dismissable: false, label: "esc back" });
  const goBack = (): void => dialog.pop();
  // A save closes the screen and the menu under it, back to home.
  const done = (): void => dialog.clear();

  /* ---------- actions ---------- */

  const target = (): typeof sel => {
    if (!sel) say("Nobody is open yet.", "warn");
    return sel;
  };

  /**
   * The session a message or a new name is for, as it is now: it may have gone since the dialog
   * opened. Then the dialog closes with a note rather than writing to another one.
   */
  const still = (id: string, label: string): typeof sel => {
    const now = store.getState().sessions.find((s) => s.id === id);
    if (!now) say(`${label} is gone.`, "warn");
    return now;
  };

  // Each `start` opens a dialog and says whether it did; `back` when it opens over the menu.
  const startMessage = (pick: typeof sel, back = false): boolean => {
    if (!pick) return false;
    const label = sessionLabel(pick, all);
    dialog.push(
      <DialogPrompt
        placeholder="what should it do?"
        action="Send"
        onSubmit={async (text) => {
          const to = still(pick.id, label);
          if (!to) return;
          try {
            await actions.send(to.name, text);
          } catch (e) {
            return reasonOf(e, "That did not send.");
          }
          say(`Sent to ${label}.`);
        }}
      />,
      { title: `Message ${sessionTitle(pick)}`, size: "medium", back },
    );
    return true;
  };

  /** Answer the oldest thing the selected session waits on you for. */
  const startAnswer = (back = false): boolean => {
    const who = target();
    if (!who) return false;
    const label = sessionLabel(who, all);
    const needs = who.needsYou ?? [];
    const first = needs[0];
    if (!first) {
      say(`${label} isn't waiting on you.`, "info");
      return false;
    }
    dialog.push(
      <NeedDialog
        who={sessionTitle(who)}
        need={first}
        more={needs.length - 1}
        live={{ store, sessionId: who.id }}
        onGone={(why) =>
          say(
            why === "expired" ? `${label} stopped waiting.` : `${label} isn't waiting on you now.`,
            "info",
          )
        }
        {...(who.remote ? { elsewhere: who.deviceName ?? "that computer" } : {})}
        onAnswer={async (answer) => {
          try {
            await actions.answerNeed(who.id, first.id, answer);
          } catch (e) {
            return reasonOf(e, "That did not send. Try again.");
          }
          say(`Answered ${label}.`);
        }}
      />,
      { title: "Needs you", size: "medium", back },
    );
    return true;
  };

  const startLead = (back = false, pick?: Session): boolean => {
    const who = pick ?? target();
    if (!who) return false;
    const label = sessionLabel(who, all);
    if (who.isOrchestrator) {
      say(`${label} is already in charge.`, "info");
      return false;
    }
    if (who.remote) {
      say("That one's on another computer. Pick one here.", "warn");
      return false;
    }
    dialog.push(
      <DialogConfirm
        message={`Make ${sessionTitle(who)} the lead?`}
        detail="The lead hands out the work to the others. Its helpers, open tasks and waiting questions move to the new lead."
        defaultNo
        onYes={() => {
          const before = store.getState().swap?.n;
          actions.setLead(who.id).then(
            // A swap already said what moved.
            () => {
              if (store.getState().swap?.n === before) say(`${label} is in charge now.`);
            },
            (e: unknown) => say(reasonOf(e), "error"),
          );
        }}
      />,
      { title: "Put in charge", size: "small", back },
    );
    return true;
  };

  /** A list of the sessions on this computer to put in charge, away ones and a closed lead too. */
  const startPickLead = (): boolean => {
    const here = all.filter((s) => !s.remote);
    if (here.length === 0) {
      say("Nobody is open yet.", "warn");
      return false;
    }
    const items: ChoiceItem[] = here.map((s) => ({
      id: s.id,
      label: sessionTitle(s),
      hint: s.isOrchestrator ? leadBadge(s) : stateText(s, nowMs),
    }));
    dialog.push(
      <DialogSelect
        items={items}
        filter={false}
        onSelect={(id) => {
          const who = store.getState().sessions.find((s) => s.id === id);
          if (who) startLead(false, who);
        }}
      />,
      { title: "Pick a lead", size: "medium" },
    );
    return true;
  };

  const startRename = (back = false): boolean => {
    const who = target();
    if (!who) return false;
    if (who.remote) {
      say("That one's on another computer. Rename it there.", "warn");
      return false;
    }
    const label = sessionLabel(who, all);
    dialog.push(
      <DialogPrompt
        initial={shortName(who.name)}
        placeholder="a short name"
        action="Rename"
        onSubmit={async (name) => {
          const now = still(who.id, label);
          if (!now || name === now.name) return;
          if (!SESSION_NAME_PATTERN.test(name)) {
            return "Use lowercase letters, numbers, dots, dashes or @.";
          }
          try {
            await actions.rename(now.id, name);
          } catch (e) {
            return reasonOf(e);
          }
          say(`Renamed to ${name}.`);
        }}
      />,
      { title: `Rename ${sessionTitle(who)}`, size: "small", back },
    );
    return true;
  };

  const startRemove = (back = false): boolean => {
    const who = target();
    if (!who) return false;
    if (who.remote) {
      say("That one's on another computer. Remove it there.", "warn");
      return false;
    }
    dialog.push(
      <DialogConfirm
        message={
          who.status === "offline"
            ? `Remove ${who.name} from the list?`
            : `${who.name} is still running. It will come back when it next checks in. Remove it anyway?`
        }
        detail="Its unread messages go too."
        yes="Remove"
        no="Keep"
        defaultNo
        onYes={() => {
          actions.remove(who.id).then(
            () => say(`Removed ${who.name}.`),
            (e: unknown) => say(reasonOf(e, "That did not work."), "error"),
          );
        }}
      />,
      { title: "Remove", size: "small", back },
    );
    return true;
  };

  const openDownloads = (): void =>
    open(
      <HelperDownloadsScreen
        actions={actions}
        onBack={goBack}
        onSaved={(on) => {
          done();
          void actions.refreshSetup();
          say(
            on ? "Conveno will download helper add-ons when needed." : "Helper downloads are off.",
          );
        }}
        onFailed={(e) => {
          done();
          say(reasonOf(e, "That did not save."), "error");
        }}
      />,
      "Helper downloads",
      "medium",
    );

  /** Tools that are set up here and can run in the background. */
  const helperTools = (): HelperTool[] =>
    (state.setup?.clis ?? []).flatMap((c) =>
      c.chosen !== false && c.status === "ready" && SPAWN_TABLE[c.cli]?.acp
        ? [{ cli: c.cli, name: c.label, ...(c.helperBlock ? { blocked: c.helperBlock } : {}) }]
        : [],
    );

  const startHelper = (back = false): boolean => {
    const tools = helperTools();
    if (tools.length === 0) {
      say("No tool is ready to run a helper yet. Try Your tools (press c).", "warn");
      return false;
    }
    dialog.push(
      <StartHelperScreen
        actions={actions}
        tools={tools}
        windows={actions.canOpenWindow()}
        onOpenDownloads={openDownloads}
        onBack={goBack}
        onStarted={(label, name) => {
          done();
          say(`Started ${name ?? label}. It shows up on the list soon.`);
        }}
      />,
      { title: "Start a helper", size: "large", dismissable: false, label: "esc back", back },
    );
    return true;
  };

  const startUpdate = (back = false): boolean => {
    dialog.push(<UpdateScreen actions={actions} update={state.update} onBack={goBack} />, {
      title: "Update Conveno",
      size: "medium",
      dismissable: false,
      label: "esc back",
      back,
    });
    return true;
  };

  const startStop = (back = false): boolean => {
    const who = target();
    if (!who) return false;
    if (who.remote) {
      say("That one's on another computer. Stop it there.", "warn");
      return false;
    }
    if (!who.spawned) {
      say("Conveno didn't start that one, so it can't stop it. Use x to remove it.", "warn");
      return false;
    }
    dialog.push(
      <DialogConfirm
        message={`Stop ${who.name}?`}
        detail="It ends what it is doing and goes offline. You can start another one any time."
        yes="Stop it"
        no="Keep it"
        defaultNo
        onYes={() => {
          say(`Stopping ${who.name}…`, "info");
          actions.stop(who.id).then(
            () => say(`Stopped ${who.name}.`),
            (e: unknown) => say(reasonOf(e, "That did not stop."), "error"),
          );
        }}
      />,
      { title: "Stop", size: "small", back },
    );
    return true;
  };

  // Helper access, Helper models and Helper downloads. Each opens over this; Esc comes back here.
  const openHelperSettings = (back = false): void => {
    dialog.push(
      <DialogSelect
        items={HELPER_SETTINGS}
        filter={false}
        closeOnSelect={false}
        onSelect={(id) => pick(id)}
      />,
      { title: "Helper settings", size: "small", back },
    );
  };

  const startCheck = (back = false): void => {
    dialog.push(
      <CheckupScreen
        actions={actions}
        onBack={goBack}
        onSetUp={() => {
          dialog.clear();
          onSetup();
        }}
        onFix={(list, after) =>
          open(
            <FixScreen
              problems={list}
              actions={actions}
              onBack={() => {
                goBack();
                after();
              }}
            />,
            "Fix",
          )
        }
      />,
      { title: "Your tools", size: "large", dismissable: false, label: "esc back", back },
    );
  };

  const startFix = (): void => {
    if (problems.length === 0) {
      say("Nothing here needs a fix. Press c to check your setup.", "info");
      return;
    }
    open(<FixScreen problems={problems} actions={actions} onBack={goBack} />, "Fix");
  };

  const models = (): void => {
    const box = dialogBox(columns, rows, "large");
    const room = boxInner(box.width, box.maxHeight);
    open(
      <WorkerModelsScreen
        actions={actions}
        height={Math.max(5, room.height - 4)}
        onBack={goBack}
        onSaved={(text) => {
          done();
          say(text);
        }}
        onFailed={(e) => {
          done();
          say(reasonOf(e, "That did not save."), "error");
        }}
      />,
      "Helper models",
    );
  };

  /** Does what a menu or key list row says. True when that opened a dialog. */
  const pick = (id: string, back = false): boolean => {
    if (id === "answer") return startAnswer(back);
    if (id === "send") return startMessage(target(), back);
    if (id === "lead") return startLead(back);
    if (id === "rename") return startRename(back);
    if (id === "remove") return startRemove(back);
    if (id === "start") return startHelper(back);
    if (id === "stop") return startStop(back);
    if (id === "update") return startUpdate(back);
    if (id === "activity") return openActivity(back);
    if (id === "peek") return openPeek(back);
    if (id === "computers")
      open(<ComputersScreen store={store} deps={deps} onBack={goBack} />, "Other computers");
    else if (id === "account")
      open(<AccountScreen store={store} deps={deps} onBack={goBack} />, "Account", "medium");
    else if (id === "workers")
      open(
        <WorkerAccessScreen
          actions={actions}
          onBack={goBack}
          onSaved={(c) => {
            done();
            say(`Helpers now get ${c.access} access.`);
          }}
          onFailed={(e) => {
            done();
            say(reasonOf(e, "That did not save."), "error");
          }}
        />,
        "Helper access",
      );
    else if (id === "limits")
      open(
        <LimitsScreen
          actions={actions}
          onBack={goBack}
          onSaved={(c) => {
            done();
            say(
              c.turns === 0 && c.hops === 0
                ? "Limits saved. Sessions are not paused by a limit."
                : "Limits saved.",
            );
          }}
          onFailed={(e) => {
            done();
            say(reasonOf(e, "That did not save."), "error");
          }}
        />,
        "Limits",
      );
    else if (id === "models") models();
    else if (id === "check") startCheck(back);
    else if (id === "helpers") openHelperSettings(back);
    else if (id === "downloads") openDownloads();
    else if (id === "uninstall")
      dialog.push(
        <DialogConfirm
          message="Remove Conveno?"
          detail="This removes Conveno from all your AI tools and stops it. Your tools keep working as before."
          yes="Remove it"
          no="Keep Conveno"
          defaultNo
          onYes={() =>
            open(
              <UninstallScreen
                deps={deps}
                beforeRun={() => store.close()}
                onFinish={(farewell) => onQuit(farewell)}
              />,
              "Uninstall Conveno",
            )
          }
        />,
        { title: "Uninstall Conveno", size: "small", back },
      );
    else {
      if (id === "fix") startFix();
      else if (id === "menu") openMenu();
      else if (id === "keys") openKeys();
      else if (id === "quit") onQuit();
      return false;
    }
    return true;
  };

  // A dialog picked from the menu opens over it, so Esc and Back come back to the menu (with its
  // filter). Anything else closes the menu first.
  const OVER_MENU = new Set([
    "answer",
    "send",
    "peek",
    "lead",
    "rename",
    "remove",
    "start",
    "stop",
    "update",
    "check",
    "helpers",
    "limits",
    "activity",
    "computers",
    "account",
    "uninstall",
  ]);
  const fromMenu = (id: string): void => {
    if (!OVER_MENU.has(id)) {
      dialog.pop();
      pick(id);
    } else if (!pick(id, true)) dialog.pop();
  };

  function openMenu(): void {
    dialog.push(
      <DialogSelect
        items={menuItems({
          ...(sel
            ? {
                session: {
                  remote: !!sel.remote,
                  spawned: !!sel.spawned,
                  needs: (sel.needsYou?.length ?? 0) > 0,
                },
              }
            : {}),
          docked,
          update: !!state.update && !state.update.installed,
        })}
        onSelect={fromMenu}
        closeOnSelect={false}
        placeholder="Type to narrow the list"
      />,
      { title: "What would you like to do?", size: "large" },
    );
  }

  /** The detail of the selected session as a dialog, when it is not docked on the right. */
  function openPeek(back = false, from = target(), show = dialog.push): boolean {
    if (!from || docked) return false;
    show(
      <PeekDialog
        store={store}
        id={from.id}
        onMove={(by) => {
          // The order home shows now; the dialog follows the selection.
          const now = sessionRows(store.getState().sessions).flatMap((r) =>
            r.kind === "session" ? [r.session] : [],
          );
          // From the selection as the last key left it: several keys can arrive before a render.
          const at = now.findIndex((s) => s.id === (liveSel.get() ?? from.id));
          const next = now[at + by];
          if (!next) return;
          liveSel.set(next.id);
          setSelId(next.id);
          openPeek(back, next, dialog.replace);
        }}
        onMessage={() => startMessage(still(from.id, sessionLabel(from, all)))}
      />,
      { title: sessionLabel(from, store.getState().sessions), size: "medium", back, keepRows: 2 },
    );
    return true;
  }

  function openActivity(back = false): boolean {
    dialog.push(<ActivityDialog store={store} />, { title: "Activity", size: "large", back });
    return true;
  }

  function openKeys(): void {
    dialog.push(<DialogSelect items={KEY_ITEMS} filter={false} onSelect={(id) => pick(id)} />, {
      title: "All the keys",
      size: "medium",
      keepRows: 2,
    });
  }

  /* ---------- keys ---------- */

  // Several keys can arrive before a render, so step from the selection the last key left.
  const move = (by: number): void => {
    const from = ordered.findIndex((s) => s.id === liveSel.get());
    const next = ordered[Math.max(0, Math.min(ordered.length - 1, Math.max(from, 0) + by))];
    if (next) {
      liveSel.set(next.id);
      setSelId(next.id);
    }
  };

  useInput((input, key) => {
    // A prompt with text in it clears that first.
    if (key.ctrl && input === "c" && !dialog.drafting()) onQuit();
  });

  useKeys((input, key) => {
    if (key.ctrl && input === "p") return openMenu();
    if (key.ctrl) return;
    if (key.upArrow) return move(-1);
    if (key.downArrow) return move(1);
    if (key.return || input === "m") return startMessage(target());
    if (input === " ") return openPeek();
    if (input === "y") return void startAnswer();
    if (input === "a") return openActivity();
    if (input === "l") return startLead();
    if (banner && input === "p") return void startPickLead();
    if (banner && input === "w") return setWaiting(leadKey);
    if (input === "r") return startRename();
    if (input === "x") return startRemove();
    if (input === "n") return startHelper();
    if (input === "s") return startStop();
    if (input === "u") return startUpdate();
    if (input === "c") return startCheck();
    if (input === "f") return startFix();
    if (input === "/") return openMenu();
    if (input === "?") return openKeys();
    if (input === "q") return onQuit();
  });

  /* ---------- layout ---------- */

  if (breakpoint === "tiny" || rows < minHomeRows(breakpoint)) {
    return (
      <Box width={columns}>
        <Text wrap="truncate" {...k.ink}>
          {cut(breakpoint === "tiny" ? TOO_NARROW : TOO_SHORT, columns, k.ascii)}
        </Text>
      </Box>
    );
  }

  const width = columns - 2;
  const heads = breakpoint !== "narrow";
  const empty = all.length === 0;
  const bannerText = banner
    ? `${k.ascii ? "!" : "▲"} ${lead && isClosed(lead) ? "Your lead's window is closed." : "Your lead is away."} Messages for it are kept. Press p to pick another lead or w to keep waiting.`
    : "";
  // A limit stopped a session (the lead first): the person hears it plainly, whoever is looking.
  const limited =
    lead?.wakeStopped && lead.wakeStopped.reason !== "quick_wakes"
      ? lead
      : all.find((x) => x.wakeStopped && x.wakeStopped.reason !== "quick_wakes");
  const limitText = limited ? `${k.ascii ? "!" : "▲"} ${limitBannerText(limited, all)}` : "";
  const bannerLines = [
    ...(banner ? wrapRows(bannerText, width) : []),
    ...(limited ? wrapRows(limitText, width) : []),
  ];
  const bannerRows = bannerLines.length;
  const lay = layoutHome(
    width,
    rows,
    breakpoint,
    empty ? 2 : tableRows.length + (heads ? 1 : 0),
    (toast ? toastRows(toast.text, width) : 1) + bannerRows,
  );
  const showActivity = lay.activityH > 0;
  const sessIn = boxInner(lay.mainW, lay.sessionsH, lay.boxed);
  const actIn = boxInner(lay.mainW, lay.activityH, lay.boxed);

  const need = all.filter(needsYou).length;
  const denied = all.filter(wasDenied).length;
  const remote = all.filter((s) => s.remote).length;
  const counts: HeaderCount[] = [
    { text: `${all.length} open`, tone: "ink" },
    { text: `${need} need you`, tone: need > 0 ? "warn" : "quiet" },
    ...(denied > 0 ? [{ text: `${denied} denied`, tone: "error" as const }] : []),
    ...(remote > 0 ? [{ text: `${remote} on other computers` }] : []),
  ];
  const relay = state.relay?.state;
  const middle =
    state.connection === "daemon-down"
      ? "reconnecting…"
      : state.connection === "stopped"
        ? "stopped · run conveno setup to start it"
        : state.connection === "connecting"
          ? "connecting…"
          : state.connection === "error"
            ? "can't reach Conveno"
            : relay === "connected"
              ? "running · other computers connected"
              : relay === "connecting" || relay === "disconnected"
                ? "running · reaching other computers…"
                : relay === "upgrade_required"
                  ? "running · update Conveno to reach other computers"
                  : relay === "device_limit"
                    ? "running · computer limit reached"
                    : "running";

  // At 80 columns the list fits down to "n new helper"; lower priorities go first (see DESIGN.md).
  const update = state.update && !state.update.installed ? state.update : undefined;
  const updateKey: KeyHint[] = update ? [{ k: "u", label: "update", send: "u", priority: 11 }] : [];
  const keys: KeyHint[] = empty
    ? [
        { k: "a", label: "activity", send: "a", priority: 4 },
        { k: "n", label: "new helper", send: "n", priority: 8 },
        ...updateKey,
        { k: "/", label: "menu", send: "/", priority: 10 },
        { k: "?", label: "keys", send: "?" },
        { k: "q", label: "quit", send: "q", priority: 1 },
      ]
    : [
        { k: "↑↓", label: "move", priority: 6 },
        { k: "enter", label: "message", send: "\r", priority: 9 },
        ...((sel?.needsYou?.length ?? 0) > 0
          ? [{ k: "y", label: "answer", send: "y", priority: 10 }]
          : []),
        { k: "a", label: "activity", send: "a", priority: showActivity ? 5 : 7 },
        ...(docked ? [] : [{ k: "space", label: "peek", send: " ", priority: 7 }]),
        { k: "l", label: "lead", send: "l", priority: 4 },
        { k: "r", label: "rename", send: "r", priority: 3 },
        { k: "n", label: "new helper", send: "n", priority: 8 },
        { k: "x", label: "remove", send: "x", priority: 2 },
        ...(problems.length > 0 ? [{ k: "f", label: "fix", send: "f", priority: 8 }] : []),
        ...updateKey,
        { k: "/", label: "menu", send: "/", priority: 10 },
        { k: "?", label: "keys", send: "?" },
        { k: "q", label: "quit", send: "q", priority: 1 },
      ];

  const selRow = sel
    ? tableRows.findIndex((r) => r.kind === "session" && r.session.id === sel.id)
    : -1;
  const sessions = empty ? (
    <Box flexDirection="column">
      <Text wrap="truncate" {...strong(k)} {...k.ink}>
        {cut("No AI tools open yet.", sessIn.width, k.ascii)}
      </Text>
      {wrapRows("Open any connected tool and it shows up here.", sessIn.width)
        .slice(0, Math.max(1, sessIn.height - 1))
        .map((row) => (
          <Text key={row} wrap="truncate" {...k.quiet}>
            {row}
          </Text>
        ))}
    </Box>
  ) : (
    <Table
      columns={sessionColumns({
        ascii: k.ascii,
        compact: width < 80,
        flash,
        rows: tableRows,
        now: nowMs,
      })}
      rows={tableRows}
      width={sessIn.width}
      height={sessIn.height}
      selected={selRow}
      heads={heads}
      keyOf={(r) => r.key}
      heading={(r) => (r.kind === "head" ? r.text : undefined)}
      onSelect={(i) => {
        const r = tableRows[i];
        if (r?.kind === "session") setSelId(r.session.id);
      }}
      onActivate={(i) => {
        const r = tableRows[i];
        if (r?.kind === "session") {
          setSelId(r.session.id);
          startMessage(r.session);
        }
      }}
    />
  );

  // The status line: a toast, the problem, or a hint.
  let status: ReactNode = <Text> </Text>;
  if (toast) {
    status = (
      <Toast
        key={toast.n}
        text={toast.text}
        tone={toast.tone}
        width={width}
        onDone={() => setToast((t) => (t?.n === toast.n ? undefined : t))}
      />
    );
  } else if (problems.length > 0) {
    status = (
      <Text wrap="truncate" {...tint(k.c.warn)}>
        {cut(`${k.ascii ? "!" : "▲"} ${problemLine(problems)}`, width, k.ascii)}
      </Text>
    );
  } else if (state.update) {
    const u = state.update;
    status = (
      <Text wrap="truncate" {...tint(k.c.entry)}>
        {cut(
          u.installed
            ? `Conveno ${u.latest} is installed. Restart Conveno to use it.`
            : `Conveno ${u.latest} is out. Press u to update.`,
          width,
          k.ascii,
        )}
      </Text>
    );
  } else if (!lead && !empty) {
    status = (
      <Text wrap="truncate" {...k.quiet}>
        {cut("No one's in charge. Press l to pick one.", width, k.ascii)}
      </Text>
    );
  } else if (!showActivity && state.activity.length > 0) {
    // No room for the Activity box: its newest line shows here, and `a` opens the rest.
    const e = state.activity[state.activity.length - 1];
    if (e) {
      status = (
        <Text wrap="truncate" {...k.quiet}>
          {cut(`${clock(e.at)}  ${e.text}`, width, k.ascii)}
        </Text>
      );
    }
  }

  const bodyH = lay.sessionsH + lay.activityH;

  return (
    <Box width={columns} height={rows} flexDirection="column" paddingX={1}>
      {/* Stopped by an uninstall: the counts are old news, and the way back has to show. */}
      <HeaderBar
        width={width}
        middle={middle}
        counts={state.connection === "stopped" ? [] : counts}
      />
      {bannerLines.map((row, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: wrapped lines of two notices
        <Text key={`${i}:${row}`} wrap="truncate" {...tint(k.c.warn)}>
          {row}
        </Text>
      ))}
      <Box height={bodyH} width={width}>
        <Box flexDirection="column" width={lay.mainW} flexShrink={0}>
          <TitledBox
            width={lay.mainW}
            height={lay.sessionsH}
            title="Sessions"
            label={empty ? "" : `↑↓ ${all.length}`}
            focused
            boxed={lay.boxed}
          >
            {sessions}
          </TitledBox>
          {showActivity ? (
            <TitledBox width={lay.mainW} height={lay.activityH} title="Activity" boxed={lay.boxed}>
              <ActivityList entries={state.activity} width={actIn.width} height={actIn.height} />
            </TitledBox>
          ) : null}
        </Box>
        {docked ? (
          <Box marginLeft={1} flexShrink={0}>
            <TitledBox
              width={lay.detailW}
              height={bodyH}
              title={sel ? sessionLabel(sel, all) : "Details"}
              label="enter message"
            >
              {sel ? (
                <DetailBody
                  session={sel}
                  all={all}
                  activity={state.activity}
                  now={nowMs}
                  width={boxInner(lay.detailW, bodyH).width}
                  height={boxInner(lay.detailW, bodyH).height}
                />
              ) : (
                <Text {...k.quiet}>Pick a session to see it here.</Text>
              )}
            </TitledBox>
          </Box>
        ) : null}
      </Box>
      {status}
      <KeyBar keys={keys} width={width} />
    </Box>
  );
}
