# Changelog

## 0.2.10 (2026-12-26)

The stable release of the 0.2.10 test builds (rc.1 to rc.3, below). In short:

- OpenCode: a session you use through OpenCode's web page is listed and can be messaged once you send a prompt there.
- The app's menu has Restart Conveno, Stop or start Conveno and Update Conveno. After you quit, one line says whether Conveno is still running and how to change that.
- An update you stop, or one that fails, no longer leaves Conveno stopped or half installed. The version you had is put back.
- Windows: quitting the app no longer crashes the console.
- A helper's request is no longer approved when the helper loses its connection while the question is open.
- Updates work with pnpm 12.
- The README and SECURITY.md say plainly what helpers may do, which ways into each tool its maker does not document, and what has not been tested.

## 0.2.10-rc.3 (2026-12-26)

### Fixed

- Stopping an update while npm unpacks files no longer leaves half a copy, or no `conveno` command at all. The version you had is put back, or the new one is kept if it was already complete.
- Windows: quitting the app no longer crashes the console, and its closing line shows.

## 0.2.10-rc.2 (2026-12-26)

### Changed

- The app's menu has "Restart Conveno", "Stop or start Conveno" (was "Background service"), "Update Conveno" (now always there) and "Quit (Conveno keeps running)". Searching the menu for daemon, service, background, restart or version finds them.
- After the app closes, one line says whether Conveno is still running or stopped, and the command to change that.
- At 80 columns "q quit" stays in the key bar.
- The stop question says Conveno stays stopped until you start it or log in again.
- After an update the app says to close it and open it again, not to "restart Conveno".

### Fixed

- A helper's request is no longer approved when the helper loses the connection to Conveno while the question is open, with unanswered requests set to "allow". It asks again after reconnecting, within the same time limit, and denies if that limit passes first.
- Stopping an update half way (Ctrl+C, a closed terminal) no longer leaves Conveno stopped and "not set up". `conveno update` ends the install, starts the version that is installed, and exits with an error. In the app, `q` and Ctrl+C wait until the update is done.
- A failed update starts Conveno again, unless you had stopped it before.
- If a new version's background service does not start, the update puts the version you had back and says so, instead of saying "Updated".
- Updates with pnpm 12 no longer report a failure after a good install, and the background service starts from the new copy.
- While Conveno updates, AI tools and commands say "Conveno is updating. Try again in a minute." and do not start it. `conveno status` says it too. AI tools opened before you installed this version may still start their own copy during an update; the update then replaces it.
- An update checks that it can write to the global install folder before it stops anything.
- A stable version is no longer offered a test version that a test build had found.

## 0.2.10-rc.1 (2026-12-25)

### Fixed

- OpenCode: a session you use only through OpenCode's web page is now listed and can be messaged. Before, it showed up only after it had called a Conveno tool, and could drop off the list seconds later.

## 0.2.9 (2026-12-25)

### Changed

- Pro no longer has a free trial. The app's "Start 14-day trial" button is now "Get Pro", and it opens the billing page, which goes straight to Checkout after you sign in. A subscription that is already in a trial still shows its days left.
- The README's pricing answer says the same in every language.

## 0.2.8 (2026-12-21)

The stable release of the 0.2.8 test builds (rc.1 to rc.11, below). In short:

- Antigravity: each remote-control chat (`agy remote-control serve`) and each desktop app chat is its own session in its own project folder. Remote-control chats can be messaged and woken one by one, and stay wakeable when Antigravity restarts or updates itself.
- Idle Claude Code sessions run by `claude remote-control` can be woken by a message.
- When a wake can't get through, the session shows why instead of quietly staying unwakeable.
- Conveno runs under the login service on Linux and macOS, so the system restarts it after a crash. Stopping it holds until you start it again. New: `conveno daemon restart`, and a Background service screen in the app.
- Turning on web approval from the Computers screen works.
- A stopped helper no longer leaves its session on "needs you".
- Non-English text: text fields delete whole characters, `conveno status` lines up Chinese, Japanese and Korean text, and folders like `Jürgen` or `项目` get sensible session names (a session in such a folder gets its new name after you update).
- The README is in 12 languages.

## 0.2.8-rc.11 (2026-12-21)

### Fixed

- Text fields in the app (the message box and the filters) move and delete by whole characters, so backspace on an emoji or an accented letter no longer leaves half a character behind.
- `conveno status` lines up its columns when session details hold Chinese, Japanese or Korean text.
- Session names made from folder names keep accented letters as plain ones (`Jürgen` becomes `jurgen`, not `j-rgen`), and a folder with no Latin letters (such as `项目`) gets `workspace-` plus a short code that stays the same for that folder, so two such folders no longer share a name. A session in such a folder gets its new name after you update.
- Long messages, questions and status lines are no longer cut in the middle of an emoji.

### Changed

- The README is now also in German, French, Indonesian, Italian, Russian and Traditional Chinese.

## 0.2.8-rc.10 (2026-12-20)

### Added

- The Grok chip (`cli-gk`) in the brand icons.

### Fixed

- Antigravity sessions stay wakeable when Antigravity restarts or updates itself and moves to a new port. Conveno now reads the new port before each wake instead of sending to the old one. Before, messages waited until someone typed in the chat.
- When a wake can't reach Antigravity, the session shows why (for example "port 43655 refused") instead of quietly staying unwakeable. A brief refusal while Antigravity restarts no longer ends the wake.
- A Codex session whose wake keeps failing no longer flips between wakeable and not wakeable, and Conveno tries it again after a Codex update.
- Grok sessions pick up a renewed wake route after a failed send.

### Changed

- Dependency updates, including miniflare 5 for the relay tests.

## 0.2.8-rc.9 (2026-12-14)

### Fixed

- Idle Claude Code sessions run by `claude remote-control` can be woken by a message. Before, they only got it when they next took a turn.
- A Claude Code session restarted while Conveno was updating could not be woken until someone typed in it. It can now.
- Conveno now wakes an idle Claude Code session through Claude Code's own inbox even when its background listener is not running.

## 0.2.8-rc.8 (2026-12-14)

### Changed

- Stopping Conveno (`conveno daemon stop` or Stop in the app) now holds until you start it again or log in. Before, an open AI session started it again a second later. While stopped, Conveno's tools in your AI sessions say it is stopped and how to start it.

### Fixed

- When an AI session starts Conveno, it now goes through the login service on Linux and macOS too, so the system restarts it after a crash.

## 0.2.8-rc.7 (2026-12-14)

### Fixed

- On Linux and macOS, starting or restarting Conveno (from the command line, the app or after an update) now goes through the login service, so the system restarts Conveno if it ever crashes. Before, it ran on its own until the next login.

## 0.2.8-rc.6 (2026-12-14)

### Added

- `conveno daemon restart`.
- Background service in the app's menu: whether Conveno runs, its version, how long it has run and whether it starts at login, with Restart, Stop and Start.
- Start helper in the app can pick the effort and another folder.

### Changed

- The Antigravity desktop app: each chat is now its own session, in its own project folder. Before, all chats showed as one "Antigravity app" session in the app's install folder. App chats still can't be woken by a message.
- Quitting the app says Conveno keeps running.

## 0.2.8-rc.5 (2026-12-14)

### Fixed

- After updating to 0.2.8-rc.4, AI sessions still running an older Conveno could not list sessions while an Antigravity remote-control chat was open. They can again.

## 0.2.8-rc.4 (2026-12-14)

### Changed

- Antigravity remote control (`agy remote-control serve`): each chat is now its own session, in its own project folder, and can be messaged and woken on its own. Before, all chats showed as one session.

## 0.2.8-rc.3 (2026-12-14)

### Fixed

- A Claude Code helper that was stopped while it waited for permission no longer leaves its session on "needs you".
- A "needs you" that ran out of time goes away while Conveno runs, not only after it restarts.

## 0.2.8-rc.2 (2026-12-14)

### Fixed

- Turning on web approval from the Computers screen now adds the passkey. Before, it always said "No passkey is waiting to be added."

## 0.2.8-rc.1 (2026-12-14)

### Fixed

- The first time Conveno sets itself to start at login, `conveno daemon start` no longer says the service did not start while it runs.
- On Linux, AI tools started outside a login session (from a system service, cron or tmux) now find Conveno's service, instead of seeing it as not running.

## 0.2.7 (2026-12-13)

The stable release of the 0.2.7 test builds (rc.1 to rc.4, below). In short:

- Linking computers is a yes on both: sign in on the new computer, and both computers show the same 8-digit number. No codes to type.
- You can also approve a new computer on the web with a passkey. Your other computers wait an hour before sharing with it, unless you choose Keep it.
- The background service starts when you log in and keeps running, so linked computers stay reachable.
- Reset all computers on the dashboard signs every computer out, and each starts over cleanly when you sign in again.
- A new session's first message to another computer arrives, and checking a sent message says whether it was delivered.
- New command: `conveno update`.
- Every computer needs 0.2.7 to link. Run `conveno update` on each.

## 0.2.7-rc.4 (2026-12-13)

### Fixed

- After signing in from the app, your computer connects at once, instead of up to half a minute later.
- A computer signed out while it asks to link tells your other computers, so their request closes.
- A new link request shows at once, instead of waiting behind the end of an earlier one.
- Removing a computer by a name that several share lists their ids.

## 0.2.7-rc.3 (2026-12-13)

### Fixed

- A new session's first message to a session on another computer now arrives, instead of being refused as from an unknown sender.
- Checking a message you sent to another computer now says whether it was delivered or refused, not only that it was sent.

## 0.2.7-rc.2 (2026-12-13)

### Fixed

- After all computers are reset, or a login ends, Conveno notices at once and asks you to sign in. The Account screen checks with the server and shows your real plan.
- A computer that was linked before a reset starts over cleanly when you sign in again, instead of showing a conflict.
- The first computer of an account sets itself up reliably and tries again if the relay does not answer.
- Signing in shows up right away, and a link that is running stops with a plain message when the computer signs out.
- While a reset is still finishing, sign-in says so and waits.
- The relay answers with an error instead of going quiet when something goes wrong.

## 0.2.7-rc.1 (2026-12-12)

### Changed

- Linking computers is simpler. Sign in on the new computer, then say yes on a computer you already use: both show the same 8-digit number, and you press Yes on both. No codes to type and no "who goes first". Your first computer needs no linking at all.
- A link request shows on top of any screen in Conveno, or as a system notification when Conveno is closed.
- You can also approve a new computer on the web with a passkey you set up once from a linked computer. It is less secure, so your other computers tell you and wait an hour before sharing with it, unless you choose Keep it.
- After three refusals within an hour, a computer stops showing new requests for an hour and tells you once.
- Computers can rename themselves at any time, also after linking.
- `conveno devices link` (on the new computer) and `conveno devices approve` (on one you already use) replace `join` and `pair`. `conveno devices requests` lists waiting requests.
- Every computer needs Conveno 0.2.7 to link.
- The background service no longer stops by itself after 10 minutes without a session. It keeps running, so linked computers stay reachable.
- `conveno setup` and `conveno daemon start` now set the service to start when you log in (a systemd user unit on Linux, a LaunchAgent on macOS, a Run entry on Windows). On Linux and macOS it also starts again after a crash. `conveno daemon stop` keeps it stopped until your next login, and `conveno uninstall` removes the login start.
- A linked computer whose person signed out now shows as signed out, quietly, in Other computers and `conveno devices`, instead of offline. It stays in the list until you remove it.
- New command: `conveno update`. It does what `u` does in the app and prints the result.
- If the update cannot replace files that are in use on Windows, it now says to close your AI tools and try again.

### Fixed

- The header no longer says other computers are connected when none is linked.
- Activity shows your own sends again after reopening Conveno.

## 0.2.6 (2026-12-12)

The stable release of the 0.2.6 test builds (rc.1 to rc.17, below). In short:

- Every session is equal: no lead. Helpers ask you, not another session, when they need a permission or an answer, and you can answer from Conveno's screen.
- Messages show what happened to them: delivered, read, waiting, couldn't deliver, or its turn failed with the reason.
- Grok and Antigravity windows wake by themselves on Windows, macOS and Linux, after their first message.
- Clearer screens: no odd line breaks at normal window sizes, plainer linking steps, and a terms notice that fits.
- Pressing `u` installs exactly the new version and restarts the background service on it.
- Linked computers: up to 64 on Pro, with daily message limits that keep the relay fair.

## 0.2.6-rc.17 (2026-12-12)

### Fixed

- A test build of Conveno now sees newer test builds and the release, so `u` offers them.
- `conveno daemon start` replaces a background service left on an older version.
- The terms notice in plain output is on three short lines, like in the app.

## 0.2.6-rc.16 (2026-12-12)

### Changed

- Linking two computers now shows the steps in order: the code to type on the other computer, then where to type the code it shows.
- The Other computers key bar no longer lists the list code. `i` still shows it.

### Fixed

- Text in the app no longer breaks onto a new line in odd places at normal window sizes.
- The terms notice at the end of setup no longer wraps.
- Stopping a link no longer shows in the success colour. It now says to start again on both computers.
- When no other computer is linked, this computer shows "not linked yet" instead of "offline".
- A Grok window that has not run a turn yet is no longer woken. Its messages wait until the first prompt typed there. Before, the woken turn could fail with Grok's "Model unavailable" error.
- The in-app update (`u`) installs exactly the version it announced, keeps the background service stopped during the install, then starts it from the new files and checks it runs that version.
- An Antigravity window waiting at agy's "Do you trust the contents of this project?" screen no longer shows as working.

## 0.2.6-rc.15 (2026-12-12)

### Fixed

- A message that wakes a Grok window with no turn yet now runs on the model that window would use. Before, the turn could fail with Grok's "Model unavailable" error.

## 0.2.6-rc.14 (2026-12-12)

### Changed

- `conveno setup` no longer adds an `agy` launcher. It lost to agy's own folder on PATH.
- A woken Antigravity turn no longer runs the relay step first.

### Fixed

- Antigravity windows Conveno opens are now woken quietly. agy removes the token from its own environment, so the window that starts agy now hands it to the daemon.
- After `/clear` in an Antigravity window, a message wakes the new conversation, not the old one. A message sent before the next prompt there now waits for it. Before, it ran in the old conversation, out of sight, and was marked read.
- Conveno no longer makes an Antigravity window it opened print a TLS handshake error.
- A session can no longer send a message to itself.
- When Conveno wakes a Grok window and the turn fails, the sender now gets a failed note with Grok's own error text, such as a usage limit. Before, the sender heard nothing.
- On Windows, the Grok listener no longer dies a few seconds after the window opens. Grok ended it with the session start hook, which then showed as timed out in the window.
- A failed woken Grok turn now says why, in Grok's own words. Before, the reason was lost.
- When a message you send wakes a turn that fails, `conveno` now shows "Its turn failed" with the reason in Activity and in the session's last messages, also when you open it later.
- A Grok listener that was killed no longer leaves its lock file behind. The next listener removes it.

## 0.2.6-rc.13 (2026-12-12)

### Changed

- Antigravity windows Conveno opens are woken without any step in the chat.
- `conveno setup` adds an `agy` launcher, so Antigravity windows you open yourself wake the same quiet way.
- In other Antigravity windows the relay step ends quietly: no "Done" reply and no extra model turn.

### Fixed

- An Antigravity window attached to agy's shared server no longer shows up twice in Conveno.
- On Windows, a fresh Grok window can be woken before anyone types in it. Before, Conveno never started its Grok listener there, so messages waited for the first typed message.

## 0.2.6-rc.12 (2026-12-12)

### Fixed

- A woken Grok turn runs on the model the window already uses. Before, Grok fell back to its own default model, and the turn could fail.
- Grok on Windows is woken quietly like on Linux and macOS, without asking the model to start a watcher. The watcher stays as a fallback.

## 0.2.6-rc.11 (2026-12-12)

### Fixed

- A Grok helper starts one Conveno connection instead of two.
- `agy -p` no longer prints a stray "Done" after its answer.
- Updating from the app stops Conveno's background service first. On Windows, if open AI tools still hold Conveno's files, it says to close them and press u again.

## 0.2.6-rc.10 (2026-12-12)

### Fixed

- A Codex helper started in its own window now gets its name and registers also when Codex's shared server was already running, or when the window's first hook arrives before Conveno sees the window.
- New Codex windows are noticed again after the last Codex window closed while Codex's shared server kept running.
- When a helper's window fails to start, Conveno ends it and tells you to close the window if it is still open.

## 0.2.6-rc.9 (2026-12-11)

### Fixed

- A Codex helper started in its own window gets the name it was given, instead of an automatic one, and the start no longer reports a false timeout.
- A closed Codex window no longer leaves a session stuck at "working".
- When a helper's window really does fail to start, Conveno only says it closed the window if it did.

## 0.2.6-rc.8 (2026-12-11)

### Added

- `conveno status --json` prints the session list as JSON.
- `conveno rename` suggests the closest session name when it can't find the one you typed.

### Changed

- Pro's wording now says it links up to 64 computers, the real limit.
- Linked computers send their session list only when it changes, plus a check every 10 minutes, instead of every minute.
- Session lists between linked computers go straight to the other computer and are no longer stored on the relay.
- Linked computers have a daily message limit, much higher on Pro. Normal use stays well under it.

## 0.2.6-rc.7 (2026-12-11)

### Fixed

- A permission prompt from a Claude background helper stays on Conveno's screen after the main turn ends, until it is answered.

### Changed

- Conveno keeps its 20 newest error logs and removes older ones.
- Docs and README pictures now match the current app.

## 0.2.6-rc.6 (2026-12-11)

Setup now ends with one line: by using Conveno you agree to the Terms and Privacy Policy.

### Added

- Anonymous usage data: version, system, rough counts in ranges and a short code for a known failure, with a random id that changes every month. Nothing is sent until the terms line has been shown once. `DO_NOT_TRACK=1` or `CONVENO_TELEMETRY=0` turns it off, `CONVENO_TELEMETRY_DEBUG=1` prints each event and sends nothing. See the README.

### Fixed

- With two Codex windows open in one folder, the list no longer shows a third idle row for the folder's shared connection, here or on linked computers.

## 0.2.6-rc.5 (2026-12-10)

### Changed

- Helpers have three levels instead of four: Read only, Edit and Everything. Research is gone because it was almost the same as Read only. A saved Research setting now reads as Read only, and the setup step uses one short line per choice.

### Fixed

- A "needs you" for a permission prompt no longer stays on Conveno's screen after the prompt is gone from its window. It ends when the window's turn ends.
- A Codex window that opened with a second conversation no longer shows as an extra session. Once only one is left, Conveno folds them into one row.

## 0.2.6-rc.4 (2026-12-10)

After updating, restart your open AI windows and update every computer you linked. A window or a computer still on the old version can't read the new session data.

### Changed

- All sessions are equal now. There is no lead. Any session can message any other session and wake it, and the session that gets the message replies itself when it is asked to, the way Claude Code's own sessions do. Nothing comes back by itself. A message from another session shows the sender's name, a line saying it is from another session and not from you, and how to reply.
- Setup only asks which tools to connect. The lead question is gone, and so are `conveno lead`, the `--lead` flag, the `become_lead` and `orchestrate` tools, the `lead` recipient and "Let the lead answer too". A message sent to `lead` now fails with "No session named lead".
- A helper is a background session with no window, from any tool, and any session can start one with `spawn_session`. It stays until it is stopped. Each time it finishes, the session that started it gets one short "finished" note with its last answer, up to 2,000 characters. The whole answer is in the helper's details in Conveno. Helpers no longer send a result for every task.
- Only you answer a helper's question or permission request. It shows on Conveno's screen and in a question box in the window of the session that started the helper, and nowhere else. A question from a session you opened yourself stays in that window and on Conveno's screen.
- The home screen groups sessions by computer, then by folder. A helper sits under the session that started it and reads "helper · started by <name>". A session on another computer that is waiting for you shows as waiting, and what it asks stays on that computer.
- The STATE column shows one word, such as working, idle or closed, with more text only when you have to act: a permission request, a question, a denial, or a pause from a limit. The model column is gone.
- `list_sessions` has a "STARTED BY" column instead of "LEAD", and `whoami` prints "Helper: started by <name>" for a helper.

### Added

- A `stop_helper` tool. A session can stop a helper it started. You can stop any helper on your computer from Conveno or with `conveno stop`. When the session that started a helper closes, the helper stops once it is idle.

### Fixed

- Setup and uninstall leave your Claude Code and OpenCode config files exactly as they were, byte for byte. Before, an entry you wrote on one line could be reformatted.
- A message waiting for a window that closed no longer goes to a new window that later gets the same name. It stays undelivered, and the sender is told.
- When Codex's folder path is too long for Conveno to reach its background server, Conveno says so instead of a connection error.

## 0.2.6-rc.3 (2026-12-09)

### Fixed

- A lead working in a folder outside your home folder (for example `C:\Projects\app`) can start helpers there again. A helper may now start in your home folder, or in any folder where a tool connected to Conveno is open, or inside one. This includes the lead's own folder, which is the default. Other folders, like `C:\Windows` or `/etc`, are still refused, and the message says which folders are allowed. `conveno spawn` without `--cwd` follows the same rule. Windows drive letters, letter case on Windows and macOS, and linked folders are compared correctly.

## 0.2.6-rc.2 (2026-12-09)

After updating, run `conveno setup` once so every tool gets the new hooks and plugins.

### Added

- OpenCode (2.4.5 and newer): a window that is still on its home screen wakes when a message comes for it. Conveno opens a session in that window with its model, shows it and runs the message as the first turn. It waits until you have not typed for two seconds, and a draft you were writing stays on the home screen. Two windows in one folder are now two sessions, so a message wakes only the window it was sent to. A message for a window that is already in a session works as before. Run `conveno setup` to get the new plugin; older OpenCode keeps waiting for the first prompt.
- A new "research" level for what background helpers may do: they can read, search and look things up on the web, but cannot edit files or run commands. `conveno spawn --access research`, the `spawn_session` tool and setup take it too. The default stays "everything".
- When a helper waits on you for a permission or a question, the lead's window can now show it as a question box. Conveno tells the lead, the lead opens the box, and you pick the answer there. The lead never sees what you typed. With no lead, the box goes to the session that last messaged the helper. If neither can show it, you answer on Conveno's screen or in the helper's window as before. The first answer counts, and the box closes everywhere else. Esc closes the box without answering.
- A "Limits" item in Conveno's settings menu. Choose how many turns a session may start by itself in an hour (100, 300, 1000 or no limit) and how long sessions may go back and forth with nobody typing (50, 100, 300 or no limit). The usual 300 and 100 stay. The change applies at once.
- A helper's question can now wait "until I answer". The wait choices are 1, 2, 5, 15 and 30 minutes, or until you answer; 30 minutes stays the usual.
- Claude Code: a turn that ends on an error from Claude (rate limit, sign-in, server error) now reaches the lead as a failed result with the error text, instead of nothing (run `conveno setup` again to add the hook). Grok's failed turns carry their error text too.
- A helper started from a terminal, with no lead set, keeps its result for you. It shows as an unread result on the helper in Conveno.
- Grok Build 2.0.15 and later: a window you just opened now wakes and runs a turn as soon as a message arrives, even before you type. Grok is no longer asked to start a watcher, so there is no extra command to approve. In the default full-screen view the turn runs right away and shows when you touch the window. With `--minimal` it shows live. Grok 1, and windows where this cannot work, keep using the watcher.

### Changed

- One set of words everywhere: the session in charge is the "lead" and the others are "helpers". The menu items are now "Helper access" and "Helper models", the setup flag is `--helper-access`, `conveno stop <helper>` says helper, and the messages and tool descriptions Conveno shows to AI tools say lead and helper. The old `--worker-access` flag, the `orchestrate` tool and the `orchestrator` recipient still work, and saved settings are unchanged.
- The `list_sessions` column that marked the lead is now "LEAD" (was "ORCH"), and `whoami` prints "Lead:".
- The lead stays the lead. A missed heartbeat, a computer that slept, an MCP reconnect, a closed window or a daemon restart no longer clear it. Only you change it (or remove it), or the lead session ends for good.
- A session that stops answering for a moment is now "away" instead of offline, and nothing is lost: its permission requests, questions and "tell me when done" watches stay. Messages to an away or closed session are kept for it, as long as the docs promised (7 days with unread messages, 24 hours without), instead of being deleted after a minute and at every daemon start.
- Switching the lead moves the work with it: reports sent to the lead, helpers the old lead started, their waiting requests and the "tell me when done" watches. Both sessions get a notice that wakes them, and a task the old lead sent before the switch is still a task.
- A Claude Code window you just opened now wakes on a Conveno message before its first prompt. This was off by default; set `wakeBeforeFirstPrompt` to `false` in settings to turn it off.
- The app keeps an away session on the map, dimmed, with "away since 14:02", and keeps a closed lead as "closed". After 2 minutes without the lead, a line at the top says its messages are kept and lets you pick another lead or keep waiting. When the lead changes, one note says what moved to the new one.
- A new Codex window now wakes on a Conveno message before you type anything, when Codex uses its shared background server (the default). Two new windows in one folder each get only their own messages. A window started with `--no-daemon` gets its messages after its first prompt, and `conveno doctor` says so.
- OpenCode: the plugin is now a folder, `plugins/conveno/`, not the single file `plugins/conveno.js`. `conveno setup` moves an old install over by itself, and `conveno uninstall` removes the folder.
- Limits no longer stop real work. A session can wake itself 300 times an hour (was 60), and a chain of replies runs 100 rounds (was 20). Conveno's own notices (a helper finished, a helper needs you) do not count toward either. When a limit does stop a session, the lead and the sender get a plain notice, and it shows on the session's row: "<name> paused: it woke itself 300 times this hour. It goes on when you send it a message."

- Antigravity: the wake relay is now almost invisible. The agent runs `conveno agy-relay` once per window, when Conveno asks, and it returns at once: agy shows one folded line and no running task, and nothing more after `/clear` or `/resume`. Conveno's background service now runs the relay for the window, keeps what it needs in memory only, follows the window to its new conversation, and stops when the window closes. Setup now allows the relay command by default, so agy never asks for it, and uninstall removes the rule. After the background service restarts, the next turn starts the relay again. Run `conveno setup` again.

### Fixed

- A message to a session that a limit paused no longer says "It starts on it now". The lead is told it is paused and waits until the person writes to it, or, for the hourly limit, until the hour has room again.
- What the person types in a Claude Code helper's window while its task runs now reaches the lead, even when Claude Code holds it and runs it after the task's result.
- A message sent by name to a Codex window that was closed goes to the Codex window open in the same folder, and the lead is told. With several open there, the lead is asked to pick one.
- After Codex's background server updates itself, its open windows and new ones show up in Conveno again without restarting anything. Conveno now checks the server's list every 30 seconds and connects again when it gets no answer.
- A Codex window started with its own server (for example `codex --profile`) is now shown as waiting for its first message, and the lead is told to ask the person to type there first, instead of "Saved for its next turn".
- A lead window you quit and brought back (`codex resume`, `claude --resume`) is asked for a helper's question again. Before, Conveno forgot that the window could show a question box, so the lead was told to send you to Conveno's screen instead.

- Codex: while a window waits on a permission or a question, Conveno reads the conversation again every few seconds. If Codex's shared background server restarted behind the scenes (it updates itself), the "needs you" line now goes away instead of staying for good. A turn that ends already cleared it.
- A turn-end report that starts with a byte order mark (a Windows tool writing the input) is read instead of dropped. When a Codex answer still arrives empty, it is the model service sending the final message without its text, as one gateway does; Codex shows nothing then either, and the lead is told Conveno could not read the answer.
- Codex: an open window is no longer taken for closed because a word in its prompt or options looks like a Codex command (`codex "review and apply the fix"`, `codex --profile debug`). Only the command itself counts, and on Linux each argument is read apart. A window started with `-C` in another folder counts for that folder. A check that finds no window now never takes a session in a turn offline, nor one whose window it never saw.
- Codex: a new window no longer takes the name of a closed window that can come back. The old window returns under its own name, and mail sent to that name waits for it.
- Codex: a question box in a Codex lead no longer ends after 60 seconds. `conveno setup` sets `tool_timeout_sec = 900` on Conveno's MCP server in Codex's config (a longer value you set stays), and `conveno uninstall` removes it with the rest.
- When Conveno restarts while a question box is open, an answer in that box is no longer called "answered elsewhere". The lead is told the question is still open and to show it again.
- Merging two sessions of one Codex window now also moves the folded session's open questions, the "tell me when done" watches on it and its paused wakes.
- A question box shows the next question when the oldest one belongs to a session that is gone.
- Conveno remembers which Codex windows it saw open or closed across a restart, compares folders without case on macOS, and reads the process list once per check round on Windows.
- An Antigravity window's wake runs only agy itself.
- Codex: opening a new `codex` in a folder where a window was quit no longer brings the old session back or runs its stored messages in a hidden conversation. The old session stays closed with its messages until its own conversation is resumed. If it was the lead, the new window becomes the lead and gets the stored messages and open tasks.
- Codex: a closed session now comes back only when its own conversation is back in a window (`codex resume <id>`). A new `codex` in the same folder, or resuming another conversation there, no longer brings it back or runs its saved message where nobody can see it. A new window in a closed lead's folder still takes over the lead, and its saved messages go to that window's conversation.
- The back-and-forth limit stops a lead and helper loop for real. Before, the lead's own answer to the pause note restarted the loop at once. Now a paused session takes nothing until you type in its window, send it a message from Conveno or raise the limit in Settings: not the lead's next task, not a note. A turn started by a pause note or a "finished" note still counts toward the limit. The hourly pause ends when the hour has room again or when you write; a task from the lead no longer lifts it.
- A helper's answer always reaches the lead. Before, it was dropped when the helper had sent the lead anything since the task came, such as a progress note, or Conveno's own note that a model could not be set or a tool call was not allowed. Now the result always comes, says "it also sent you 2 messages while on it" when it did, and Conveno's notes about a helper come from Conveno, not from the helper.
- What you type in a helper's window goes to the lead only while its task is still open: before its answer came back, or when that answer ended with a question or was interrupted or failed. Once the task came back done, your chat in that window stays there and does not wake the lead.
- A turn end kept on disk is no longer posted again later as the answer to the next task. Conveno removes the copy it took, remembers which turn ends it already has, and old copies are cleaned up while Conveno is not running.
- When the lead has 1000 unread messages, a helper's result no longer sticks to its task and comes back later with the next turn's text.
- A lead whose window cannot show question boxes (Grok, Antigravity) is no longer told to call `show_need` in Conveno's notes.

- A lead with no question boxes (Grok, Antigravity) is now told when a window working on its task waits on you. The note says you answer on Conveno's screen or in that window.
- Grok: pressing Ctrl+C on a lead's task no longer sends the lead an older turn's text as what it wrote so far. With nothing written, it says so.
- A lead or a closed session whose only unread item is a lead-change notice shows "idle", not "waking up".
- Notes to the lead call background helpers "helpers", not windows, and no longer say "ACP".
- Grok on Windows: a new window cannot wake before its first message, and the lead and Conveno's screen now say so, as they do for Antigravity.
- `conveno send` to a Codex window that was quit now says "Saved for when its window is back." instead of "Delivered.".
- A Codex window you quit now shows as closed within about 30 seconds, not only after something is sent to it. When you open it again with `codex resume`, Conveno marks it live and hands over what waited, with no need to type first.
- An OpenCode lead now gets Conveno's held notices, such as "You are now the lead", with the next prompt you type, and wakes no longer say "1 more waits" for them.
- `conveno setup --yes` (and setup without a terminal) now lets helpers fetch their add-ons, like the setup wizard. `--no-acp-adapters` turns it off.
- Setup no longer fails over "A settings file changed while we waited" when Claude Code moves an old `bypassPermissionsModeAccepted` setting into `~/.claude/settings.json` while setup runs. It plans the rest again from what Claude Code left.
- A Codex permission or question that Conveno showed is cleared when the turn ends, even if Codex's shared server restarted meanwhile.
- Grok Build: a helper window that Conveno woke now reports back. Before, the lead heard nothing, the task stayed open, and the next thing you typed in that window was sent to the lead as the answer. Now the lead gets the answer when the turn ends, an "interrupted" result with what was written so far if you press Ctrl+C, and a "failed" result if the turn fails. What you type later is marked as typed by you.
- `conveno setup --cli grok` (or any `--cli`) now adds to the tools you already chose and keeps your lead. Before, it replaced the list with that one tool and dropped the lead, so "tell it to ..." stopped bringing answers back. The setup screen also keeps ticking the tools that are already connected, so adding one no longer asks to remove the others.
- Grok Build as lead: questions for you now show on Conveno's screen, not as a box in Grok. Grok 2.0.15 keeps a closed box on screen and ignores its keys, which hid the next question.
- A message to a helper from a session that is not the lead now says so: no answer comes back by itself, and how to become the lead. A message to an idle window says it starts now, a busy one that it starts after its current turn.
- Closing your lead's window and opening the same tool again in the same folder now keeps the lead. The new window is the lead, with the same name, helpers, open tasks and waiting results, so what it sends comes back to it. Before, it became a second session with the same name, the lead stayed on the closed one and no results came back. The first new window takes it. This works for every tool.
- Mail for a closed session no longer reaches a new window of the same tool in that folder. The notice that a closed lead lost its role was handed to the new window, which then thought it had lost the role.
- Grok Build 2 on Windows is woken again. The Conveno listener cannot run there yet, so Grok is asked to start the watcher as before.
- An OpenCode helper with "Read and edit" access now asks before it runs a shell command, as the setup menu says. Before, it ran them without asking.
- A helper that finishes its turn while Conveno is busy, restarting or not answering no longer loses its result and stays "working". The turn end is kept on disk and Conveno posts it when it is back, once (Claude Code, Codex, Grok and OpenCode).
- When the lead sends a task, Conveno now says "Its answer comes back to you by itself when it finishes. You can end your turn." instead of pointing at `message_status`, so the lead stops checking in a loop.
- A helper's turn that fails now reaches the lead as "X's turn failed: <the error>" instead of the error shown as what the helper wrote so far.
- A question box that stays open in a lead's window after you answered on Conveno's screen: the lead is told it does nothing, and if you answer it anyway the lead tells you the first answer stands.
- An answer now applies to exactly the one request it answered. Before, "Yes (once)" was reused for the same command for ten minutes, so a repeated command ran again with nobody asked, and a repeated question got the old choice. A later identical request is a new question. "Don't ask again" is still the tool's own setting.
- "Until I answer" now really waits. Before, a helper's request was told no after 10 seconds while the question still showed on Conveno's screen. An answer that comes after a request has ended is refused with a plain message.
- Conveno's own notes to the lead (such as "call show_need") are now marked as coming from Conveno, so the lead opens the question box instead of treating them as a message from another session.
- In the lead's question box, a typed reply can be sent on its own and is no longer dropped when a choice is also picked. The typed reply wins.
- When you answered in the helper's own window, the lead is now told it was answered there, not that the helper "stopped waiting".
- OpenCode: a window you close now goes offline within seconds, and messages for it wait. Before, the session stayed idle and a message ran a turn in OpenCode's background service with no window open. Opening a window in the folder again brings the session back with its messages.
- Codex: a window you quit no longer takes work. A message for it waits until you open Codex in that folder again, instead of running a turn nobody sees.
- Codex: after you stop a turn (Esc, declining an approval, Ctrl+C) the next task from the lead wakes Codex again. Before, it waited until you typed something.
- Codex: when Codex restarts its background server by itself (it does this after updates), the window keeps its Conveno session, its open task and its result. Before, the window came back as a new session and the lead never got the result.
- Switching the lead now moves the open tasks too. A task the old lead gave a window or a helper reports to the new lead, so results that come after the switch reach and wake the new lead, not the old one. Questions that were routed to the old lead's window move to the new lead's window, and the old lead's open question box closes. The switch dialog and the note afterwards say what moved.
- The session list follows the lead switch at once: a helper is drawn under the lead it now reports to.
- Limits: "No limit" for back and forth in a row now means no limit, also when the hourly limit is lower. A message you type starts the count over for the session you typed in, and an old chain that stopped no longer holds back or lends its count to a new one.
- After an hourly limit stopped a session, typing in its window now lifts the pause, instead of giving it one turn and pausing it again.
- When a limit stops a session, Conveno's screen now says so in a line at the top, with how to go on. A paused lead is no longer told about itself, and a helper's question is shown on Conveno's screen, not sent to a window that cannot be woken.
- Default `conveno setup` now sets up the Claude Code and Codex helper add-ons: it lets Conveno fetch them with npx unless you said no before. `conveno doctor` points to Helper downloads in Conveno's Helper settings, which exists, instead of back to setup.
- Helper access: "Let the lead answer too" (was "Lead answers") reads on or off, and the wait screen says that questions show on Conveno's screen and in the lead's window and only you answer them.
- `conveno doctor` and `conveno status` after an uninstall say "Conveno is not set up. Type conveno to set it up." with no advice to start the service.
- `conveno uninstall`: says where your history and backups stay, puts a restored file back with its old permissions (Codex's `config.toml` came back as 600), removes the empty `~/.gemini` folders Conveno made, names one date ("Conveno will undo the setup from 8 Dec 12:31.") and says it is stopping the background service.
- The setup screen no longer uses a long dash for a skipped tool, counts the Codex approval question from the first step, calls Grok Build 2 "(beta)" the same way everywhere, and only says "Claude Code is open. Restart it" when that Claude Code runs with this home folder. The Antigravity "choose always allow" note is gone, since setup writes that rule. Setup details say "you", and `conveno setup --help` matches the walk-through.
- A closed lead now says "Your lead's window is closed." (away still says away). The details and keys boxes no longer cover "No one's in charge" at 80x24. A session that hit its hourly limit shows as idle in its details, not "waking up".
- "computer" instead of "machine" in sign-in messages, and `conveno spawn` prints plain words (no ACP, host pid or adapter).
- The `orchestrate` tool is no longer listed to the lead's model; it still works as an alias for `become_lead`.
- A message to "claude", "codex", "antigravity" and the other tools' plain names now reaches the one other window of that tool. With several, the reply lists them: "There are 2 Claude Code windows: claude@a-1, claude@b-2. Pick one." A session's exact name still wins.
- Codex as the lead: while Conveno's own question box is open, the lead no longer also shows as "needs you · Codex is waiting for your permission".
- Antigravity: the relay command now prints one short line ("Relay on. End your turn now.") and the model is asked to reply with just "Done". Before, it printed nothing, and one model thought for minutes about an empty reply while another ran the command twice. Running it twice is harmless.
- Antigravity: when a lead sends to a new window that has not had its first message yet, it is now told that Antigravity can only wake after its first message and to ask you to type anything there. Conveno's screen shows "waits for its first message" on that window, and `conveno doctor` says so too.
- Antigravity: the short reply to Conveno's own relay start (a "." after the first message) is no longer sent to the lead as a result, so it no longer starts another lead turn.
- A new lead window no longer starts a turn nobody typed. Becoming (or stopping being) the lead now shows with the next turn instead of waking the session.
- The lead's own question box no longer shows up as something the lead is waiting on, and a need of the lead is never passed on to a helper. It stays on Conveno's screen.
- Notices from Conveno now read as plain sentences ("Conveno: You are now the lead session.") with no internal names.
- Windows: Conveno's background service now starts outside the window that started it. Before, closing an Antigravity window (or a terminal tab or SSH session) that had started it ended it, and every other window stopped waking until its next turn. It is now started through WMI, so it stays up whatever window opens or closes. If WMI is not available it starts as before. The first line of `daemon-start.log` says which way it started.
- The first Claude Code window after login could not be woken until its first turn ended, because its listener gave up when Conveno's background service was not running yet. It now waits up to a minute for it.
- When the lead gives a session a task, the session's answer now comes back to the lead by itself when its turn ends, like a subagent's. This works for windows you opened in Claude Code, Codex, OpenCode, Grok and Antigravity, and for background helpers, which now look the same to the lead. Nobody needs to say "report back", and the session does not need to send it. The lead sees which task it answers and how the turn ended: done, ended with a question, or stopped early with what it wrote so far. A turn you type in that window while the task is open is reported too. A helper started from a terminal reports to the lead. A task that reaches a session in the middle of a turn is now shown to it as the lead's task.
- Claude Code: pressing Esc no longer leaves the session busy, so the next message wakes it (Claude Code 2.1.335 or newer; run `conveno setup` again).
- Grok: a message handed over right after you stopped a turn, which Grok never started, now goes back to waiting instead of showing as read.
- The inbox now shows the newest messages first when you ask for all of them, so a new answer is never cut off.
- A message you send now always goes through and wakes the session, in a window too. It clears a paused session and the Claude Code quick-wake stop.
- A session keeps its name, messages and lead role after `/mcp` reconnects, after `claude --resume` or `codex resume`, and when its window is reopened. Helpers keep reporting to the lead after it reconnects.
- Background helpers no longer stop when the computer wakes from sleep.
- Questions to you and "tell me when done" watches survive a daemon restart.
- A helper's task now survives a daemon restart, so its answer still reaches the lead.
- Windows: each process lookup left a `conveno-wmi-*.js` file in the temp folder (69 on one computer). One file per script is now reused, and the old ones are removed when the daemon starts.
- A background helper's answer now reaches the lead by itself. The first task says who it is from and that the answer goes back automatically. When the helper's turn ends and it did not send anything, its final answer is sent to the lead as its reply (a long one wakes the lead with a preview and stays whole in the inbox). If the helper stopped early (refused, ran out of room, hit its limit, or was cancelled), the message says so.
- `conveno watch` now does nothing inside a background helper, and Grok's rules tell helpers not to start a watcher, so a Grok helper no longer fights Conveno for its messages.
- "Tell me when it is done" no longer says "done" while a message you sent to that session is still on its way to it. It waits for the session to do the work.
- The "read only" level now also lets helpers fetch web pages.
- A message now shows as read as soon as the turn that carried it starts or ends, even when the helper never opens its inbox. Held, refused and unsure messages stay as they were.

## 0.2.6-rc.1 (2026-12-08)

### Added

- Antigravity: when Antigravity asks to run a command, Conveno shows it as waiting in Antigravity's window, and clears it once you answer.
- Groundwork for "needs you": a helper can tell Conveno it is waiting on you for a permission or a question, and Conveno keeps track of the answer. Only you can answer, from Conveno's screen.
- Grok: when Grok asks to approve a tool call or asks you a question, Conveno shows it as waiting in Grok's own window.
- Antigravity: when a helper session asks you a question, you can answer it from Conveno's screen. Any other question shows as waiting in Antigravity's window.
- Antigravity: the relay that wakes an idle conversation now runs as a background service, so Antigravity no longer counts the conversation as busy while it waits.
- Conveno now keeps a clearer record of each message: stored, delivered, held by the tool, refused, unknown or read. A message that may already have arrived is never sent again by itself.
- When a helper is waiting on you, its row on Conveno's screen says "needs you" with the question. Press `y` to answer: allow or deny a request, pick a choice, or type an answer. If only the helper's own window can answer, Conveno says so.
- Background helpers now ask you, not the lead, when they want to do something their access does not cover, and they can ask you questions too. The lead hears that a helper is waiting for you but cannot answer for you. To let the lead answer again, turn on "Lead answers" in worker access.
- The lead can ask to be told once when a helper finishes, and can send a message "record only" so it waits for the next turn without waking anyone.
- Codex: when Codex's background server is running, Conveno hands messages to it directly and sees the moment Codex starts working on them, so a message shows as delivered instead of a guess. Without it, Conveno uses `codex queue` as before.
- Codex: when a Codex window waits for your permission or has a question, Conveno's screen shows it, with a note to answer in the Codex window.
- Claude Code: an idle session is now woken through Claude Code's own inbox, which works in every permission mode. The background hook stays as the fallback, for older Claude Code versions and when Claude Code is set to hold messages from other sessions.
- Claude Code: when Claude asks for permission or asks you a question, Conveno knows the session is waiting for you. You can answer from Conveno's screen or in the window, whichever comes first. Forms from other tools can only be answered in the window.
- `conveno doctor` says how idle Claude Code sessions are woken, and warns when Claude Code holds or drops messages from your other sessions.
- Claude Code: `conveno setup` now lets Claude use Conveno's own tools (send, notify_when_done, list_sessions and the rest) without asking each time, the same as Grok and Antigravity. `conveno uninstall` takes the rule out again, and leaves one you had added yourself.
- `conveno doctor` warns when a terminal carries `CLAUDE_CODE_ENTRYPOINT` from another Claude Code, which makes Conveno's hooks skip.
- You can now see what happened to a message you sent: "Delivered", "Read", "Waiting until it's free", "Couldn't deliver", "Not sure it arrived" or "Saved for its next turn". `conveno send` prints it, the new `message_status` tool gives it to a session, and Conveno's Activity list notes a message that was held, refused or not sure.

### Changed

- OpenCode 2: a folder now appears in Conveno only while an OpenCode window is open in it. OpenCode's background service used to list every folder it had ever loaded and keep them online after the window closed. A folder goes offline when its last window closes and comes back when one opens again.
- OpenCode 2: a message to an idle OpenCode session now goes straight to delivered. It no longer shows as held for the current turn first.
- A helper's question or permission request now waits 30 minutes for you instead of 2, so stepping away no longer loses it. You can still pick a shorter wait in Helper access.
- The lead is only told that a helper waits on you when it started that helper.
- The state "on next prompt" now reads "when you type".
- Codex: when you press Esc on a running turn, Conveno now sees it at once. Messages it had handed to Codex show as unread straight away, and new ones wait for your next prompt instead of piling up in Codex.
- Codex helpers started in the background now use the same Codex as your own windows, not the copy that comes with the helper package.
- Conveno now stops waking a Claude Code window after 7 quick wake-ups in a row, just under Claude Code's own limit, and says so on its row and in the window instead of going quiet. Typing in the window starts it again.
- Automatic turns are limited to 60 an hour per session (was 20), so a lead with several busy helpers keeps going. Back-and-forth between sessions still stops after 20 rounds with nobody typing. The row now says when a limit stopped a session.
- Version checks now use a lowest supported version for each tool and a list of versions with known problems, kept up to date online. `conveno doctor` tells you in one line when a tool is too old or has a known problem. Supported: Claude Code 2.1.331 or newer, Codex 0.157.0, OpenCode 2.2.1, Antigravity 1.5.25, Grok Build 1.0.100 and Grok Build 2.0.5 (beta).
- OpenCode 1 is no longer supported. Conveno now needs OpenCode 2.2.1 or newer. If you have an older OpenCode, setup and `conveno doctor` tell you to update it (`opencode upgrade --major` from OpenCode 1). `conveno uninstall` still removes what an older Conveno set up for OpenCode 1.
- Conveno follows `OPENCODE_CONFIG_DIR` when you set it, for both the OpenCode config and the Conveno plugin.
- When an OpenCode session asks for permission or asks you a question, it shows up in Conveno and you can answer it there. Questions with more than one field, and anything that looks like a password, stay in OpenCode. Answering questions from Conveno needs OpenCode 2.4.5 or newer.
- Conveno now knows how far a message to an OpenCode session got: waiting in OpenCode's queue, shown to the AI, or unknown when OpenCode stopped answering.
- The free plan now links 2 computers, and Pro links as many as you like. Before, linking computers needed Pro. A third computer on the free plan is turned away with "Free links 2 computers. Pro links as many as you like." and a button to start the 14-day trial. When Pro ends the account goes back to the free plan: your 2 most recently used computers keep working, and the others pause until you remove some or subscribe.
- Conveno now supports Grok Build 2 alongside Grok Build 1. Support for Grok Build 2 is in beta, and Conveno marks a Grok Build 2 version "(beta)".
- Grok Build 2 runs Conveno's hooks only in folders you trust, and asks you once per folder.

### Fixed

- Grok: after `/new`, messages now reach the conversation on screen. Before, they woke the previous conversation, which Grok keeps running out of sight, and Conveno still said Delivered.
- Antigravity 1.5.26: a background helper no longer asks you before each Conveno tool call, such as whoami or send. Conveno checks that the call goes to its own server, so a tool with the same name on another server still asks you.
- A message that was delivered no longer shows as "Waiting until it's free" on Conveno's screen. A late "held" from Codex or OpenCode can't move it back, and a held message that gets through now shows "Delivered".
- Clearer words for a message on hold: "On hold (Claude Code waits for your OK in its window)" instead of naming a Claude Code setting, and no more doubled full stop.
- `conveno send` to an idle Claude Code session says it was handed to Claude Code instead of "Delivered", since Claude Code may still hold it for you.
- OpenCode on Windows: an open OpenCode window keeps only its own folder online. Before, any window kept every folder the background service had loaded online.
- An open Conveno screen no longer starts the background service again after `conveno uninstall`. It says the service is stopped, and comes back once you run `conveno setup`.
- `conveno uninstall` now removes the empty Antigravity plugins folder that setup made, and the Conveno entry Antigravity adds to its own config.json.
- `conveno setup` no longer ticks a tool that is too old, and does not get it ready as a helper. The warning says how to update a tool installed with npm.
- Codex: setup can now approve Conveno's hooks when your home folder or CODEX_HOME is reached through a link.
- Uninstall now finds the Grok and Codex config that setup edited even when `GROK_HOME` or `CODEX_HOME` changed since, and no longer leaves an empty `[hooks.state]` table in Codex config or an empty `mcpServers` in `~/.claude.json`.
- Grok: the request to start the watcher is now one short line, and no longer makes Grok repeat its last answer.
- `conveno setup --dry-run` shows a long new file as one line instead of printing all of it. Doctor, pairing and helper texts say "computers" and "helpers" in plain words.
- Codex: the lowest supported version is now 0.157.0, the first that starts Codex's shared background server by itself, so Conveno can show when Codex waits on you.
- `conveno doctor` says that OpenCode older than 2.4.5 cannot answer questions from Conveno: they show in OpenCode's own window.
- `conveno uninstall` now keeps the background service stopped. An OpenCode (or other) window that was still open used to start it again a second later. Setup or any `conveno` command starts it again.
- `conveno uninstall` removes the OpenCode plugins folder when setup created it and nothing else is in it.
- Antigravity: a conversation no longer stays "busy" after you decline a tool call or press Esc, so messages are delivered again instead of waiting until you type. A helper's or subagent's own activity no longer moves or ends your conversation's turn.
- Claude Code: a message Claude Code holds or drops no longer stays in Conveno's Activity list as "woke up", and it no longer counts against the hourly wake limit.
- Conveno's screen: two things waiting on one helper no longer cause a rendering warning, the answer window closes when the question is answered elsewhere or runs out of time, and an arrow key that arrives in pieces over a slow connection is no longer typed into an answer as "[B".
- `conveno devices pair` and `join` without an account now say to sign in, instead of "The background service refused the request".
- A background helper that stopped waking itself (after 20 rounds of back-and-forth, or 60 turns in an hour) now goes on when you send it a message. It used to stay stuck, and its row said to type in a window it doesn't have.
- A question's heading and text no longer run together, and the question mark stays when the lead is told a helper is waiting. Setup, help and tool descriptions say "computer", not "machine".
- A need only the tool's own window can answer no longer says "Press y to answer", and its dialog says where to answer once. A record-only message no longer shows "waking up", and the send note is true for tools that keep messages in an inbox. Setup shows the OpenCode file it will edit.
- Codex: Conveno's tools inside Codex now find the same Conveno as your terminal when `XDG_RUNTIME_DIR`, `XDG_DATA_HOME` or `CODEX_HOME` is set. Codex starts its tool servers with only a few of your settings, so they used to look in the wrong place and fail to start. Run `conveno setup` again to update the entry.
- Grok: a background helper now keeps to its access (read or edit) even when Grok itself is set to always approve. It used to change files without asking.
- Background helpers in OpenCode and Antigravity can now ask you questions on Conveno's screen. Their questions used to be declined.
- `conveno setup` now warns when a tool is too old or has a known problem, the same way `conveno doctor` does, instead of showing a plain tick. It still sets the tool up, so it works once you update it.
- A too-old OpenCode no longer stops setup, and `conveno doctor` no longer says its config can't be read. It gives the one "too old" line. Doctor also no longer says a too-old tool is ready to be a helper.
- Grok Build is no longer shown as "(beta on 2.0)" everywhere. Only a Grok Build 2 version is marked "(beta)".
- Background helpers started over ACP now always reach the same Conveno as your windows. Grok Build 2 started their Conveno tools without XDG_RUNTIME_DIR, so on computers that set it a helper ended up talking to a second, empty Conveno and its messages went nowhere.
- A tool's background listener that started before its Conveno connection was ready could stay unable to wake that session until the tool restarted.
- Messages sent to an OpenCode session can no longer show up twice when a send is retried, and a message you remove from OpenCode's queue goes back to Conveno instead of getting lost.
- An OpenCode session wakes up for new messages again after OpenCode restarts or the plugin reloads, without you typing anything first.
- A prompt you type in OpenCode now marks the session as working right away, and starts a fresh count for automatic turns.
- An OpenCode session that you archive or move to another folder is let go, like a deleted one.
- `conveno uninstall` now leaves an empty hook list in Claude Code's settings if it was there before you set Conveno up.
- Grok: Conveno's tools now find the same Conveno as its hooks on Linux and macOS computers that set XDG_RUNTIME_DIR. Grok 2 starts tools without most of your environment, so Conveno passes that setting on.
- Antigravity: Conveno no longer counts a message as delivered when Antigravity does not know the conversation it was sent to. A message Antigravity did not confirm in time is marked as unknown and is never sent twice.
- OpenCode on Windows: a Conveno background listener is now stopped completely when OpenCode starts working or closes. Before, it could keep running and take messages it had no way to hand over.
- Claude Code: a question from Claude no longer shows up a second time as a permission request.
- After `conveno uninstall`, `conveno doctor` no longer warns that your tools are missing Conveno. It shows them as not set up, like before the first setup.
- A helper that sends a message to `lead` now reaches the session that started it, even when no session is marked as the lead.
- Claude Code: when Claude Code holds a message from Conveno, the session no longer stays "working". It is reported as held, and later messages still wake it through the background hook. A message Claude Code drops is reported as refused, not held.
- Claude Code: a message from you that wakes an idle session now says it came from you through Conveno, and why Claude Code calls it another session, instead of contradicting Claude Code's own note.

## 0.2.5 (2026-12-06)

### Fixed

- Linked computers no longer drop off the relay for a moment every 15 minutes. Conveno now switches to a fresh sign-in before the old one runs out, so messages between your computers keep flowing.
- A connection to the relay that went quiet (a sleeping laptop, a lost network) is noticed within about a minute and replaced, instead of staying "connected" while nothing gets through.
- After a lost connection Conveno now retries within 15 seconds at most (it used to wait up to a minute), and straight away when only the sign-in had run out.
- The relay keeps working when the account service is busy and refuses to send its signing keys for a while.
- Messages between your computers arrive a little faster.
- `conveno --version`, `conveno status` and other quick commands start about twice as fast.

## 0.2.4 (2026-12-06)

### Fixed

- Buying Pro (or cancelling it) now shows up in Conveno within a few minutes (at once on the account screen), without restarting it or pairing a computer.
- Your computers now show up in the web app. A computer is listed as soon as you sign in, with `conveno login` or from the app, with its name and system, and the app shows when it was added and when it was last active. Before, the list stayed empty. Signing in again on the same computer now ends the old sign-in, so the computer is listed once.
- When a Pro subscription has ended, the app no longer offers a 14-day trial on Other computers (a returning customer gets none; Checkout charges at once). It says "Your Pro plan has ended, so your computers can't reach each other." with a Subscribe button, and the header says "running · other computers need Pro" instead of a bare "running" while linked computers can't be reached.
- `conveno account` no longer tells a trial user that no card is on file: the trial takes a card up front. It now says the card is charged when the trial ends, says Pro stops when a cancelled trial ends, and offers "Subscribe again" instead of a second trial once a subscription has ended.

## 0.2.3 (2026-12-06)

### Changed

- The menu (`/` or ctrl+p) is grouped under quiet headings: This session, Team, Settings and Conveno. It leaves out what does not apply: no "This session" group on an empty home, "Stop this helper" only for a helper this computer started, and "Update Conveno" only while a newer version is known (`u` still works). It fits whole at 80x24.
- "Set up tools" and "Check setup" are one item, "Your tools" (`c`); its screen has a new `s set up again` key. "Worker access", "Worker models" and "Helper downloads" now sit under "Helper settings". "Put someone in charge" is now "Put in charge".

### Fixed

- Signing in from the app no longer cuts the address to open when the browser does not: it shows the page's short address on a row of its own, and you type the code shown above it. The setup screens show it too.
- The sign-in spinner no longer starts with a lone "c" that read like a typo.
- At the usual window sizes (120x30 in Windows Terminal, 80x25 in the classic Windows console, 80x24) URLs, codes, commands, file paths and error reasons in the app are wrapped instead of cut with "…": the session details, Check setup, Fix, Update, messages on the status line (now up to three rows, shown longer when long), the activity log, the setup details and the worker access choices. A list row too long for its line shows whole under the list while it is selected. In smaller windows, titles and buttons wrap instead of being cut.
- In the classic Windows console, `✓`, `✗`, `◉` and `◆` showed as empty boxes because its font, Consolas, does not have them. Conveno now writes `√`, `×`, `◙` and `♦` there, and `×` in Windows Terminal, whose font lacks `✗`.
- Error and warning lines from the commands wrap under themselves to the width of the terminal instead of running past it.

## 0.2.2 (2026-12-05)

### Added

- The relay can run on your own server with workerd (`packages/relay/self-host/workerd.capnp`), as well as on Cloudflare Workers. See `packages/relay/README.md`.

### Changed

- Sending a message to a session on another computer now says why it was not sent: the computer can't be reached right now, the computer is offline, or no linked computer has that name. It no longer says "No session named".
- The relay runs without an account service binding. Revocations are still enforced at the relay; they are just not reported anywhere. `wrangler.jsonc` is now a plain self-host config.

### Fixed

- Pressing ctrl+c while Conveno sets up your tools now stops the work between files, puts back anything half done, closes the app and exits at once. It prints one line saying what happened, such as "Setup stopped. Nothing was changed." Before, the screen went blank and setup kept writing for up to a minute.
- If the tool you picked to lead could not be set up, the last screen now says no one is in charge yet and offers Try again or Pick another lead, instead of "Open Codex as usual".
- A tool that does not answer no longer holds setup for a minute. Conveno checks all tools at once, waits at most 8 seconds for each, says "Still checking Codex…" when one is slow, and lets you skip it with `s`.
- The details view during setup now uses the width of the window, scrolls, and shows "more above" and "more below". In small windows it no longer cuts off the top.
- The onboarding no longer changes its step count (for example from "1 of 6" to "1 of 7") when your tools are found.
- Start a helper words its errors for the app: a folder outside your home folder and a missing helper add-on no longer say "Pass --cwd" or "Run conveno init". The add-on error offers to open Helper downloads. Spawn errors now carry a stable reason (`outside-home`, `adapter-missing`, `no-npx`, `acp-missing`, `no-window`); the command line keeps its command-style text. An error no longer stays on screen after you go back a step.
- Start a helper lists only the tools that can start now at the top; a tool that still needs its add-on or Node.js is greyed with a one-line reason.
- `conveno spawn --window` and the app's "In a new window" choice are refused where no window can be seen (Windows over SSH or in a service session, Linux with no display and no tmux, a Mac reached over SSH). Before, the window opened where nobody could see it and the start looked like it worked.
- Ctrl+C (or Ctrl+D) at a `conveno` question now exits quietly with code 130, instead of printing "Warning: Detected unsettled top-level await" and exiting 13.
- Keys that arrive together (a paste, SSH, tmux) are all used now. Four down arrows move four rows in the home table, the menu, lists, buttons, the onboarding card and the text boxes, and typed letters are no longer dropped.
- Removing a session that is still running now asks first ("api-fix is still running. It will come back when it next checks in. Remove it anyway?"). A window that comes back after it was removed keeps the name it had, including one you chose with rename.
- An old Claude Code, Codex or other tool version is a warning in the app's Check setup, as it is in `conveno doctor`. It was shown as "Blocked" and counted as a problem.
- Dialogs no longer blank the row under them, which erased frame edges and part of the key bar. Check setup lines up with the box behind it at 80 to 102 columns.
- The Other computers screen keeps its bottom border at 60 by 20 when the lists don't match, and the privacy line reads the same everywhere: "We only see names and message sizes, never content."
- The sessions table drops the MODEL column when no session has a model, so STATE gets the room.
- ASCII mode no longer shows "·" and "→" in the session details, the helper list and the activity dialog.
- The home folder shows as `~` when letter case differs on Windows and macOS. Fixes #142.
- `conveno uninstall` takes out the empty `"mcpServers": {}` it would leave in `.claude.json`, and the `.claude` and `.codex` folders it created, when nothing else is in them.
- Sending to a session on another computer (`desktop:api`) no longer says "The daemon returned an unexpected result for message.send" after the message was delivered.
- A computer that was removed from your linked computers now says so in Other computers and offers "Start over on this computer". It becomes a new computer with new keys (the removed one stays removed for good), and after signing in again it can be linked like any other. A computer that adds tells a removed one trying to join why it can't, instead of both waiting until the time runs out.
- Renaming a computer is only offered before it is linked. Its name is part of the signed list your other computers check, and that list has no rename step, so a later name showed only on this computer. The app and `conveno devices rename` now say so and how to rename it anyway.
- Esc while waiting for the other computer now really stops linking. Stopping works at every step, the other computer shows "The other computer stopped linking." at once, and typing a code after that no longer shows an internal state name.
- When both computers choose Add a computer, both now say "Both computers are waiting. On one of them choose Join with a code instead." (and the same for Join). After 20 seconds with no answer the app says what to do on the other computer, and while the relay can't be reached it says that instead of "Waiting for it".
- A wrong code says "That code doesn't match. Check both screens and try again." and empties the box. Typing this computer's own code says so without using up a try. The warning that someone may be in between is kept for a check that really failed, not for a typo.
- In a list conflict, Add and Join point at the fix (`f`) on the same screen, and "Use the other list" no longer sends you to a command when that list can't be used here.
- The Conveno service no longer stops for being idle while you link computers or while the app is open.
- The list of computers shows a newly linked computer as soon as it says "Linked.", on both computers.

## 0.2.1 (2026-12-05)

### Added

- Other computers can rename this computer (`r`) and fix lists that don't match (`f`) without leaving the app: it explains what happened, offers "Use the other list" or "Start over on this computer" with a question first, and then guides you to link again. `i` shows this computer's list code for the other side. The "run conveno devices" line is gone from the app.
- The app can now start a helper (`n`, or "Start a helper" in the menu): pick a tool, type the task, and optionally what it may do and which model. A helper you started can be stopped from the app (`s`) with a question first, separate from removing it from the list.
- "Check setup" (`c`) shows what `conveno doctor` finds in plain words, grouped per tool, with a Fix on each thing that needs one.
- "Helper downloads" in the menu turns on or off letting Conveno download the small add-on Claude Code and Codex need to run helpers, the same switch as `conveno init --acp-adapters`.
- The app can link a second computer on its own: Other computers has "Add a computer" and "Join with a code" (keys `a` and `j`), so nobody has to type `conveno devices join`. The add screen says what to do on the other computer, and a computer with no links yet offers Join first.
- The app tells you when a newer Conveno is out ("Conveno 0.2.2 is out. Press u to update."). `u`, or "Update Conveno" in the menu, installs it with the same package manager that installed Conveno (npm, pnpm, yarn or bun) and tells you to open Conveno again. When it cannot tell how Conveno was installed, it shows the one command to run. Conveno checks npm for the newest version at most once a day, with a plain request that carries nothing about you, never slows startup, and says nothing when offline. Turn it off with `CONVENO_NO_UPDATE_CHECK=1` or `"updateCheck": false` in the settings file.
- Start a helper has a "Where" choice, in the background or in a new window, when a terminal window can open on this computer. A helper in a window uses the tool's own access settings.
- `pnpm --filter @conveno/cli computers-preview` draws Other computers and Account in every state, for checking by eye.
- "Start 14-day trial" on Account and Other computers opens the billing page in the browser. Both screens read the account again when they open, on `r`, and every few seconds while you finish in the browser, so the plan and days left update without a restart.

### Changed

- The app no longer tells people to type commands. Errors about signing in, linking computers and the list of computers now come with a stable reason, and the app shows its own wording that points at Other computers. The commands keep their command-style text. Tool install and uninstall messages say to open Conveno again, `conveno --help` is grouped (the app, everyday commands, then "For scripts and technical users"), and the hints in `conveno status` and setup point to typing `conveno`.
- Onboarding is now one centred card that fits any window size. The tools step lists the supported tools with nothing ticked on first run, and you can pick before the check finishes. A tool that cannot be installed here gets its own card. A failed install shows Try again, Skip and Details as buttons, and if nothing was set up the last screen says so. Arrows, tab, space and enter, esc to go back and mouse clicks work the same on every card.

### Fixed

- The home key bar at 80 columns now keeps `n new helper` and drops `l`, `r`, `x` and `q` first. `?` still lists every key.
- The last onboarding screen no longer says your tool can reach your other computers right after sign-in. It says what to do next.
- Antigravity: the Conveno rule now tells agy how to call Conveno's tools (`call_mcp_tool`, server `conveno`, `send` takes `to` and `text`) and not to use the shell, so agy no longer guesses wrong argument names or stops at a permission prompt.
- `conveno login` keeps polling when the account server answers HTTP 429, backing off as the server asks, instead of stopping with "answered 429". Starting a login retries once, and if the network is still limited it says "Too many sign-in attempts from this network. Try again in a minute."
- Tests: the full-screen app test no longer fails on slow machines.

## 0.2.0 (2026-12-03)

### Added

- Home: the Activity box opens with the last 50 messages between your sessions (new daemon method `message.recent`, for the app only), then adds new ones as before. Message lines there are one plain line, with control characters taken out.
- Background workers can run on a chosen model and effort: `spawn_session` and `conveno spawn` take `model` and `effort` (the CLI's own names), the home menu "Worker models" sets a default per CLI, and anything unset uses the CLI's own default. The models each CLI offers are remembered and listed for the lead in `spawn_session`. A name the CLI does not offer keeps its default, and the spawner is told what is offered (or, for a worker you started yourself, it is written to the worker's log). The model and effort show as, for example, "sonnet · high" on the home screen and in `conveno status`. Workers in a window get them through the CLI's own launch flags.
- When a background worker asks for a tool call it is not allowed to make, it now asks the session that spawned it. The spawner gets a "wants to run" notice and answers with the new `answer_permission` tool (allow, always or deny). The worker waits 2 minutes by default; set `workerAskTimeoutSec` to 60, 120 or 300 in the settings file to change it.
- With no answer in time, or no spawner, a denied call stays denied. Set `workerUnanswered` to `"allow"` in the settings file to allow it instead.
- A worker waiting for an answer shows "waiting for permission: ..." as its status, and every worker shows "denied: ..." after a denial (its spawner said no, nobody answered, or it has no spawner), until its next turn.
- Worker access presets: `conveno spawn --access read|edit|full` (and an `access` option on the `spawn_session` tool, and a `workerAccess` setting) choose what a background worker may do without asking. `read` looks only, `edit` also changes files and fetches pages, `full` allows everything. Each preset also puts the CLI in its matching mode where it has one. Plain read-only commands such as `ls` and `cat` are allowed in every preset.
- You choose what background workers may do: read only (read and search files, list folders), read and edit (commands are asked), or everything (no questions). Setup asks "What may background workers do?", `conveno setup --worker-access <read|edit|full>` sets it for scripts, and `conveno setup --yes` keeps what you chose before. On the home screen, "Worker access" in the menu changes it, how long a question waits for an answer (1, 2 or 5 minutes), and whether a question nobody answered is denied or allowed. `conveno status` and `conveno doctor` show it in one line.
- `<data dir>/logs/lead.log`: one line each time the lead changes, with the new lead, the old one and how it changed (a tool, `conveno lead`, home, the preferred tool, cleared, gone offline, removed, or merged).
- Setup gets the Codex and Claude Code worker adapters ready when you allowed on-demand adapters, so the first `conveno spawn` does not spend minutes downloading. It shows as a quiet "Getting workers ready" row and never fails setup.
- Home: press `x` on a session (or pick "Remove this session" in the menu) to take a dead session off the list. Its unread messages go too. A window that is still open comes back by itself.
- A worker driven over ACP that ends a turn without replying tells its spawner, in one note with any denied tool calls.
- `<data dir>/logs/hooks.log`: one line per hook run with the time, CLI, event, the first 8 characters of the conversation id, the session it resolved to and what came of it. No message text. `CONVENO_HOOK_LOG=0` turns it off.
- Setting `wakeBeforeFirstPrompt` (Claude Code only, default off): wake a window before its first prompt.
- Idle wake in every supported CLI, on by default. A message to an idle session starts a turn as if you had typed it. Codex: `codex queue`, using the hook's thread id. Grok: a monitor running `conveno watch <session>`, with an allow rule for that command and a `~/.grok/rules/conveno.md` that starts it. Antigravity: a helper (`conveno agy-relay`). OpenCode 2.x: queued prompts at idle. Claude Code: the listener is re-armed before the hook limit. A failed wake puts the messages back (`message.requeue`).
- Pro: a message from a session on one machine wakes the target session on another the same way as a local message. Tests cover the relay wake and a local idle wake for each CLI.
- Docs: the per-CLI tables and pages describe how each CLI is woken. Sending to another machine's session works from a session; `conveno send` and spawning stay on this machine.
- Relay versions: the daemon now says which Conveno it is in the relay `hello` (optional `client` and `features`; older devices that send neither still connect). The relay can turn away versions older than its `MIN_CLIENT_VERSION` var (empty, so off, by default) with the new error `upgrade_required`. A device that gets it, or a relay frame of a protocol version it does not know during connect, stops reconnecting and shows "Update Conveno to keep using your other computers: npm i -g @conveno/cli@latest (or @next on a release candidate)" in `conveno relay status`, `conveno status`, `conveno doctor` and the app. PROTOCOL.md section 6.2 says how a future `/v2/connect` runs next to `/v1/connect`.

### Changed

- The full-screen app has a new look. Home is a full-width Sessions table: workers sit under the session that spawned them, each row shows a status in words, the model and the time since it started, and sessions that need you come first. An Activity box of up to 10 rows is below it, hidden on a short window with its newest line on the status line instead, and `a` opens the whole activity log as a dialog. On windows 140 columns or wider a detail pane sits on the right (space opens it as a dialog on narrower ones, where `↑↓` move between sessions). A header bar and a footer bar show where you are and the keys that work. The menu and every other screen open as dialogs over home. The menu, the key list and questions close with Esc or a click outside; the other screens close with Esc, which waits while Fix or Uninstall is running. The whole app works with the mouse as well as keys (click, double-click, wheel). Boxes have titles, with an ASCII fallback for terminals that cannot draw lines. Setup and first-run onboarding use the same look, with a list of steps.
- Home: a message and a new name are typed in a dialog ("Message Codex", "Rename Codex") with Cancel and Send or Rename buttons, instead of on the status line. A wrong name or a failed send says why in the dialog and keeps it open. The pairing words for another computer are typed the same way, and a wrong guess stays in the dialog.
- Home: removing another computer, uninstalling and signing out each ask first in a yes/no dialog, with keeping things as they are the default. Signing out did not ask before.
- Home: in a dialog where you type (a message, a new name, pairing words) the arrow keys reach the buttons: `↓` or tab moves from the box to the buttons, `←→` move between them, enter presses one, and `↑`, shift+tab or typing goes back to the box. Only the focused button is highlighted, so Send no longer looks pressed while you type.
- Home: a dialog opened from the menu (Send a message, Rename, Remove, Put someone in charge, Uninstall and the others) goes back to the menu on Esc, with a Back button instead of Cancel; the menu keeps what you typed in it. Opened with a key from home, it still closes to home.
- Home: the message, rename and lead dialogs always name the session, as in "Message Codex (api-fix)", even when it is the only one of its tool.
- Dialogs look layered on terminals with 256 colours or more: the screen behind goes dark and faint, the dialog has a filled panel with a thin shadow, and a dialog opened from another one hides it until it closes. With 16 colours the screen behind is drawn in bright black.
- Removed: `conveno spawn --allow` and the `allow` option of `spawn_session`. Use `--access read`, `--access edit` or `--access full` (`access` on `spawn_session`). Passing `--allow` exits 2 with a message saying so.
- The default for a background worker spawned without `--access` is `full` (unchanged from before); `read` and `edit` are opt-in.
- `conveno spawn` no longer tries to find an agent that ran it from a shell: workers it starts belong to you. Agents start workers with the `spawn_session` tool.
- The note about denied calls now says why each one was not allowed (denied by the spawner, no answer, or no spawner) instead of blaming the allow list.
- A reply from the lead (a message with `replyTo`) is framed as a plain reply with no "report back" line, so workers stop answering a "thanks" and ping-ponging. A new lead message is still a task.
- `conveno doctor` never blocks on a version. It warns only when a CLI is older than a known requirement (Claude Code 2.1.139 for exec-form hooks, Antigravity 1.5.8 for the relay rule), the warning is counted once, and the exit code is not 1 for a version. A newer CLI is not flagged. The OpenCode 2.4 floor is gone: 1.x and 2.1 to 2.4 all work.

### Fixed

- The account file (`account.json`, which holds the login's refresh token) and the daemon token are readable by you only on Windows too: they get a user-only ACL, like the device key. Before, only the POSIX mode was set, which Windows ignores.
- Self-hosted account servers keep their tokens: `conveno login` saves the account server it used (`CONVENO_API_URL`), and the CLI and the daemon send that login's tokens only there. The daemon ignored `CONVENO_API_URL` before, so it sent a self-hosted login's refresh token to `api.conveno.dev`. Links to the account page point at the same server.
- `conveno stop` finds a worker by its new name after a rename, as well as by the name it was spawned with. Before, only the old name worked. A name an online session has now always means that session: one that is not a worker started here is refused, never mixed up with a worker that was spawned under that name and renamed. The worker's notices to its spawner ("stopped", "could not run a prompt", "finished its turn without replying") use its name now too.
- Home: text that wraps no longer starts a row with a space (the Account page showed " computers join your team.").
- A worker that replied, then got a message that came in while it was replying, is no longer reported as having "finished its turn without replying" after the turn for that message.
- Home: Esc on a screen opened from the menu goes back to the menu, not home. The Activity box follows new lines again once a bigger window brings it to the bottom. "Make X the lead?" starts on No. The MODEL column shows the whole model and effort before SESSION and STATE take the spare room.
- A worker's permission request no longer gets cut off after about 45 seconds as "unanswered" with the worker briefly going offline. The daemon now keeps handling the worker's heartbeats while a request waits. If a request does end because the worker went offline, the worker is told "the worker went offline while waiting" instead of "no answer in 2 min".
- Denying a Codex permission request no longer aborts its whole turn. Conveno now picks the "continue without running it" option instead of the one that tells Codex to do something else. A request to leave Codex's sandbox has no such option, so denying it still ends the turn.
- An Antigravity worker no longer asks permission for the idle-wake relay. `conveno agy-relay` exits at once inside an ACP worker, and the relay command itself is allowed if it is asked anyway.
- A worker that replied through Codex code mode or OpenCode is no longer reported as having "finished its turn without replying". The daemon now records when a session last sent a message, and the host checks that.
- The "denied: ..." status of a worker nobody spawned now stays until its next turn, whatever the agent does after the denial, in every CLI.
- A Grok worker's plain folder listing (shown as Execute `ls`) no longer asks the lead: the read and edit presets now recognise Grok's command titles.
- ACP workers can use Conveno's own tools when the agent words the call as `Run mcp_conveno_whoami` or `Calling conveno/send`; before, Antigravity's `Run ...` form was denied.
- The "Starting the adapter with npx" message no longer claims a download or a wait of several minutes when the adapter is already cached.
- Home asks "Make <name> the lead? y/n" before `l` or the menu changes the lead, like it does for removing a session.
- Home lists `x remove` in its key bar, so removing a dead session no longer needs the help screen.
- The hook log shows the whole conversation id (`conv=`), not its first 8 characters, which were the same for Codex and Grok.
- `conveno` and `conveno setup` restart a background service left over from an older version after an upgrade; `conveno doctor` warns about it.
- The setup finish screen no longer says Codex or OpenCode is open when only their background servers run, or when setup did not change their settings.
- ACP workers can always use Conveno's own tools (such as `send`), whatever the access preset says.
- One CLI window is one Conveno session that follows its conversation. After `resume`, `/new`, `/clear` or a fork, the same session (id, name, lead role, unread mail) moves to the conversation now open in that window, in Claude Code, Codex, OpenCode, Antigravity and Grok. Before, one Codex window could become two sessions after `resume`, and OpenCode, Grok and Antigravity kept a row or a wake helper for the old conversation. A second MCP server in the same window attaches to its session. Wake helpers (the Claude listener, the Antigravity relay, the Grok watcher) stop when their conversation is no longer the window's. A session left busy by a turn that never reported its end is set idle after 30 minutes without hook activity, and Claude Code's new `SessionEnd` hook ends it at once (run `conveno init` to add it).
- The home screen says "on next prompt" instead of "waking up" for a session nothing can wake yet.
- Conveno follows the AI tools you chose in setup and no others. The choice is saved in the settings and changed only by setting up tools again. Home, `conveno doctor`, `conveno setup --yes`, the approval questions and the lead ignore tools you did not choose. The first setup ticks nothing and lists every supported CLI, and ticked rows show a clear `[x]`.
- A Claude Code window started with a prompt (as `conveno spawn` does) shows as busy during its first turn, even when the prompt came before its Conveno session registered.
- `conveno uninstall` stops a running daemon even when there is nothing else to remove.
- Hooks are faster, most of all on Windows. A hook that knows its conversation finds its session by that id and skips the process-tree lookup unless an idle conversation is starting a turn; on Windows hooks get 3.5 s instead of 2 s, and always end before the CLI's own 5 s limit.
- A worker driven over ACP no longer runs Conveno's hooks (`CONVENO_ACP_WORKER`), so a worker started from the lead's terminal can no longer mark the lead busy or take its messages. A worker's session records its ACP conversation id.
- Grok no longer runs Conveno's Claude Code hooks a second time (Grok imports `~/.claude/settings.json` hooks); `conveno hook claude` exits at once under Grok.
- A closed Codex window goes offline: Codex's `SessionEnd` hook retires the session of the thread that ended (run `conveno setup` to add it), and Conveno's MCP server exits when the process that started it is gone, so an orphaned server cannot keep a session online.
- The Antigravity desktop app, which shares the agy CLI's settings, shows as "Antigravity app" and is named after the folder it has open instead of its install folder.
- The hook log shows how long each hook took (`ms=`) and how long finding its window took (`host_ms=`, `-` when skipped), and the real outcome of a hook that finished after its time limit (`idle late`).

### Removed

Conveno is a connector again: open your CLIs, make one the lead, it hands out work, and the others wake up and start. These parts are gone, and the earlier entries below that describe them no longer apply.
- Tickets and questions: the `ask`, `answer` and `tickets` MCP tools, `conveno questions` (and `conveno tickets`), `conveno answer`, and the ticket methods and message kinds.
- The permission relay: `conveno permissions`, `conveno init --with-permission-relay`, and the `PermissionRequest` hooks. Conveno's own allow rules for its MCP tools in each CLI stay.
- Peek: `conveno peek`, the `peek_session` MCP tool, and the transcript readers behind them.
- `conveno attach`.
- `conveno forget`. The list shows online sessions only, and the daemon removes offline ones by itself.
- `conveno auto` and the auto mode switch, the `resume_auto` tool, and "paused by limit". Waking is always on for every session. A loop guard (a hop limit per message chain, and a per-session rate window that recovers by itself) stops two agents answering each other forever.
- The owner inbox, message history and desktop notifications: the You screen and the history view in the app, `CONVENO_NOTIFY`, and the notification setting. `conveno send` and replies from you stay. Messaging `you` from a session now returns a plain error: you read replies in your own session.
- `conveno doctor --verbose`.
- Spawn modes: `--mode`, `--headless`, `--acp` and `--one-shot`. A worker now runs in the background by default and stays alive. `--window` opens a visible terminal instead. The `spawn_session` tool takes an optional `window` flag in place of `mode`.
- `conveno daemon` is hidden from the help. It still works.
- Fixed: a message from you (`conveno send`, the app) could read as "Message from you (system)" with the "not from the user" notice. A sender named `you` is now always shown as the user, and the end-of-turn and wake intros say "from the user, through Conveno". Sessions started before an update keep running the old code until restarted.
- "Lead" everywhere a person or agent reads it (status, system messages); new `conveno lead --clear`; CLI errors written for agents now read for people; "background service" instead of "daemon" in messages.
- New `conveno doctor --verbose` lists each piece Conveno added to each CLI (MCP server, each hook, plugin file) as ok, missing or old. README and site have a "What Conveno adds to each CLI" table.
- Tests: the relay hub tests no longer run the Windows ACL step for every test identity, and the e2e harness clears `CLAUDE_CODE_ENTRYPOINT`.
- New MCP tool `handoff`: pass work to another session (or `you`) with the goal, where it stands, next steps and files touched. It sends the existing `handoff` message kind.
- `lead` is now a recipient alias for the session that routes work, next to `orchestrator`, and the new MCP tool `become_lead` is an alias of `orchestrate`. Old names keep working, and `lead` is a reserved session name.
- New commands: `conveno send <to> <text...> [--urgent]` (message a session as you), `conveno rename <session> <new-name>`, `conveno lead <session>`, and `conveno questions` (the old `conveno tickets` still works).
- `conveno spawn --mode window|background|once` picks how the worker runs. It means the default window, `--acp` and `--headless --one-shot`; the old flags still work.
- Desktop notifications: the daemon raises one notification when something needs you (a question or message to `you`, or a permission request you can answer), at most one per 10 seconds, with only the sender and a short redacted first line. On by default; turn it off in Setup or with `CONVENO_NOTIFY=0`.
- Docs: the READMEs and site now describe the app, the relay (Pro, preview), `send`, `rename`, `lead`, `questions`, `devices` and `relay`, and say "lead" and "questions" in place of orchestrator and tickets. The "planned" and "no relay yet" claims are gone.
- The app works with the mouse: click tabs, rows, options, buttons, checkboxes, the key bar and search results; click a selected row again (or double-click) to open it; the wheel scrolls what is under the pointer. On by default; turn it off on Setup ("Click and scroll with the mouse") or with `CONVENO_MOUSE=0`. While it is on, hold Shift to select text. Mouse reporting is switched off on every exit, including a crash.
- A session's chat in the app shows its full history and scrolls back (wheel, PgUp/PgDn, Home/End), loading older messages as you go, with "↓ N new" when messages arrive while you read. New cli-only IPC method `message.history` (the protocol stays `conveno/1`).
- The app fits any terminal width: columns flex, folders keep their end (`…/NOV-2026/win-trouble`) and show home as `~`, tables have headings, and the bars and side panel are framed as in the design.
- New: `conveno` with no arguments, in a terminal, opens a full-screen app. Five screens: Sessions (every session live, grouped by machine, with a chat view and a live view), You (questions and messages for you, permission requests to allow or deny), New (start a worker), Devices (linked machines and pairing) and Setup (your CLIs and the same checks as `conveno doctor`). `/` or Ctrl+K searches every action, `?` lists the keys. It fits the window from 60 columns up and works without colour. Built with Ink, loaded only when the app opens, so hooks are not slower. Piped, in CI or with `TERM=dumb`, `conveno` prints the help as before.
- New: sessions can message the person at the computer. `send` and `ask` accept `you` as the recipient; the app shows those on its You screen, and your replies reach the session as from the user. New cli-only IPC methods `owner.inbox`, `owner.ack` and `owner.send`, and `events.subscribe` without a session for cli connections (the protocol stays `conveno/1`). Read owner messages are pruned after 30 days or past the newest 500. Sending from the app to a session on another machine is not supported yet and says so.
- `conveno doctor`: a CLI one patch release ahead of the tested version gets only the short "newer than tested" note in the table and counts as ok. The full warning is kept for a newer minor or major version, and older than the minimum stays a problem. Claude Code and Antigravity ship patches almost daily, so doctor used to warn most days for nothing.
- Fixed (found by running the real-CLI check on Windows against the published `0.2.0-rc.1`): `conveno hook` and `conveno mcp` found no host CLI when the CLI's own command line mentioned Conveno, for example `claude -p "Use the conveno MCP tools ..."`, `codex exec` or `grok -p` with such a prompt. The launcher check read the prompt as part of launching Conveno, skipped the CLI and registered the session under the process above it. Hooks then matched no session (or two sessions that shared that process), so the session never showed busy and no message was delivered at the end of a turn. A command line now counts as a launcher only when its program is a shell, `node`, `env` or a Conveno entry point.
- Fixed: `claude -p` did not exit after its answer when Conveno's hooks were installed, until its 5-minute run limit or the day-long hook timeout. Claude Code waits for its background (`asyncRewake`) hooks at the end of a one-shot run, and Conveno's idle-wake listener never ends on its own. The listener now returns at once when `CLAUDE_CODE_ENTRYPOINT` is `sdk-cli` (`claude -p`), where there is no idle state to wake. This also affected `conveno spawn --headless claude`.
- New `conveno doctor --cli <list>` judges only the listed CLIs (a broken config or an old version of another CLI no longer fails the exit code).
- Real-CLI check: `--steps` and `--skip` choose the pair, auto and ACP steps (by id, group or CLI); each agent process tree is ended after its step (`taskkill /T` on Windows), and a run ends shortly after its CLI exits even when a server it started holds the pipes; the `doctor` step judges only the CLIs under test; Codex is no longer left out because `codex login status` says "Not logged in" with a custom provider; a Copilot run that prints "Third-party MCP servers are disabled by your organization's Copilot policy" is a skip; Claude Code runs use `--output-format stream-json`, so a timed-out step keeps its tool calls in the report; the auto step starts its scripted session before the receiver, keeps timings, and no longer expects "auto mode is on" from CLIs that cannot be woken when idle; the ACP wake step passes when the wake prompt starts a turn, whatever the model answers.
- The real-CLI check (`packages/e2e/real-cli/run.mjs`) now covers GitHub Copilot CLI (`copilot -p`), Antigravity (`agy -p`) and Grok Build (`grok -p`) as senders to Claude Code, next to OpenCode and Codex. It also checks auto delivery (a message sent while a one-shot run is mid-turn reaches it at the end of the turn after `conveno auto on`, for Claude Code and each other CLI whose one-shot mode runs hooks; a mode that never runs them is a skip) and ACP workers (`conveno spawn codex --acp` and `conveno spawn claude --acp` with a tiny task, an idle wake by a message, and the answer through `conveno attach`). Messages to the workers come from a scripted MCP session, not a model. Every step has a time limit (`--step-timeout`). A CLI that is not installed, or whose output says it is not signed in, is a skipped step with the reason; sign-in is never read from a credential file. Claude Code missing or signed out skips everything and changes nothing. The run passes `--acp-adapters` to `init` for the ACP steps (`--no-acp` and `--no-auto` skip the ACP and auto steps) and puts Conveno's `settings.json` back at the end.
- Fixed (found by a pre-release smoke test on Linux and Windows): `conveno auto on|off <name>` changed the oldest session with that name, which is usually an offline one, because names are reused. It now means the online session.
- Fixed: on Windows with Node 24, `conveno spawn --acp` for Claude Code and Codex failed with "ACP connection closed". The npx shim parser read a `SET "NPM_PREFIX_NPX_CLI_JS=..."` line of `npx.cmd` as the script to run.
- `conveno spawn` now says why a worker exited before it registered, from the log of that run, and tells you to sign in first when that was the reason. An ACP worker whose first prompt needs a sign-in is stopped, shows `Failed: Authentication required...` as its status line, and its spawner gets one message with the reason. Any other failed prompt shows as `Last prompt failed: ...`, keeps the worker running and is sent to the spawner once per reason.
- `conveno spawn codex --headless` outside a git repository runs `codex exec --skip-git-repo-check`, which turns off Codex's own check that the folder is a repository. Inside a repository nothing changes.
- A spawn that times out now ends the whole process tree it started (the terminal's runner and the CLI under it, or the one-shot run and its tools) and says it closed the terminal. Before, a visible spawn left the CLI running.
- `conveno init` prints `cursor-agent mcp enable conveno` when Cursor CLI is set up: Cursor asks to approve an MCP server that a project provides, and the home folder counts as a project. Conveno does not write Cursor's approval files.
- `conveno doctor | head` no longer prints a Node stack when the pipe closes.
- The e2e fixtures end themselves when their test home is removed, or after 10 minutes, and the e2e run fails and kills any fixture process that is still running after the last test file.
- Faster hooks on Windows: `conveno hook` took 0.55 to 0.7 s (0.09 s for bare node) and about 1 run in 50 hit the 1.2 s ancestry timeout; it now takes about 0.2 s with no outliers (numbers in the pull request). Three causes, in order of size. The hook loaded the whole CLI (MCP and ACP SDKs, every command) before doing anything: `bin.js` now loads only the hook path, and zod, ulid and toml-patch are bundled instead of being read as hundreds of small files. Node's compile cache is on, in `<data dir>/compile-cache`. And the hook ran its own cscript/WMI query of the whole process table on every turn: the hook now asks the daemon, new method `session.hostOf` (the protocol stays `conveno/1`), which keeps one WMI helper running on Windows, answers at once when no session of the hook's CLI is online, and otherwise walks only the hook's own ancestors. When the daemon cannot answer (an older daemon, a process list it may not read) the hook reads the table itself as before, including the direct-parent fallback. The hook still ends at `session.byHost`, so it delivers only to the session that owns the host pid. New `scripts/bench-hook.mjs` times N hook runs and prints the median and p99.
- Fixed: on OpenCode 2.x, auto-delivery matched no session once Conveno sessions existed in two folders on the shared background server, so end-of-turn continuation and idle wake did nothing. `session.byHost` takes an optional `cwd` (the protocol stays `conveno/1`): the daemon keeps the sessions that share the host pid and whose registered folder is the same (peek's comparison, case-insensitive on Windows) and answers when exactly one is left. `HookContext` gains `cwd`, `ownSession` passes it, and the 2.x plugin sends `ctx.location.directory`. Two sessions in the same folder are still one ambiguous pair and are documented as such. Checked live on OpenCode 2.4.3 with two folders on one server: each message woke only its own folder's session, and closing one folder's MCP server marked only that session offline.
- `conveno init` now offers the ACP adapters for Codex and Claude Code. When either CLI is installed and its adapter (`codex-acp`, `claude-agent-acp`) is not on PATH, `init` asks once whether `conveno spawn --acp` may run it with `npx -y <package>@<pinned version>` on first use. Yes or no is kept as `acpAdapterNpx` in the new `<data dir>/settings.json` (readable by you only) and is not asked again; `--acp-adapters` and `--no-acp-adapters` set it without asking and replace an earlier answer. With `--yes`, or without a terminal, nothing is asked or saved, and `init` prints the flag and the manual `npm i -g` command. The adapters are third-party packages (`@agentclientprotocol/codex-acp`, `@agentclientprotocol/claude-agent-acp`, Apache-2.0; the Claude adapter depends on Anthropic's Claude Agent SDK) that Conveno never bundles or installs. The pinned versions are in the new `acpAdapters` map in `packages/core/src/compat.json`, and the nightly compat workflow opens a pull request when a release at least 7 days old is newer (`scripts/compat/adapters.mjs`).
- A first ACP start through npx can take minutes (the Codex adapter pulls `@openai/codex`). `conveno spawn` prints "Fetching the adapter with npx", the host gets 5 minutes for `initialize` and `session/new` instead of 2, and the spawner waits up to 6 minutes for the session to register. `conveno doctor` says the first start downloads the package.
- `conveno spawn --acp` starts the ACP server from, in order: `CONVENO_ACP_<CLI>_CMD` (for example `CONVENO_ACP_CODEX_CMD`, a command and its arguments), the adapter on PATH, or the pinned package through `npx` when you allowed it. Otherwise the error names `conveno init` and the manual commands. On Windows `npx.cmd` is resolved like any other shim. The spawn record gains `adapter` (`path:<bin>`, `npx:<package>@<version>` or `override:<command>`), `conveno spawn` prints it, and `conveno doctor` shows `ready: npx -y <package>@<version> (on demand)` or the install hint, and no longer says that Conveno installs nothing.
- `conveno doctor` compares each detected CLI's version with `packages/core/src/compat.json`, which lists the highest version Conveno was checked against and the oldest it supports. A newer CLI is a warning ("newer than tested") with a short note and does not change the exit code. A CLI older than the minimum is a problem, with a hint to upgrade, and `doctor` exits 1.
- New nightly workflow `.github/workflows/compat.yml` (also `workflow_dispatch`, optionally for one CLI or one OS). For each of the seven CLIs on Linux, Windows and macOS it installs the latest release the vendor's way, runs `conveno init --yes` in a throwaway home folder, has the CLI load the result with its own commands, runs `conveno uninstall --yes` and checks the files are back. It signs in nowhere, makes no model call and needs no secrets. When everything passes on a newer version it opens a pull request that raises `verified` in `compat.json`; when a check fails it opens or updates the issue `compat: <cli> <version> breaks <check>`. Only its report job has write permissions. The scripts are in `scripts/compat/`.
- New `conveno peek <session> [-n 10] [--raw-json]` and the MCP tool `peek_session`: read the last turns (prompts, replies and tool calls) of another session on this machine. It works for Claude Code, Codex, OpenCode, GitHub Copilot CLI and Grok Build. Cursor and Antigravity answer "peek not supported for <cli> yet": their chat storage is not documented. Secrets are redacted before the text leaves the daemon and redaction cannot be turned off; it is best effort (see `SECURITY.md`). `conveno peek off [session]` stops other sessions from reading yours and `conveno peek on` allows it again; without a session name it covers every session that is online now. Every peek is logged in `<data dir>/logs/daemon.log` with who asked, whom, and how many turns, never the content. The daemon methods are `session.peek`, `session.setPeekable` and `session.setCliInfo` (see `packages/protocol/PROTOCOL.md`).
- New `conveno peek <session> [-n 10] [--raw-json]` and the MCP tool `peek_session`: read the last turns (prompts, replies and tool calls) of another session on this machine. It works for Claude Code, Codex, OpenCode, GitHub Copilot CLI and Grok Build. Cursor and Antigravity answer "peek not supported for <cli> yet": their chat storage is not documented (Cursor's hooks give a `transcript_path`, but the file format is not documented). Secrets are redacted before the text leaves the daemon and redaction cannot be turned off; it is best effort (see `SECURITY.md`). `conveno peek off [session]` stops other sessions from reading yours and `conveno peek on` allows it again; without a session name it covers every session that is online now. Every peek is logged in `<data dir>/logs/daemon.log` with who asked, whom, and how many turns, never the content. The daemon methods are `session.peek`, `session.setPeekable` and `session.setCliInfo` (see `packages/protocol/PROTOCOL.md`).
- `@conveno/redact` is now a library: `redact(text)` replaces private key blocks, AWS, GitHub, GitLab, Anthropic, OpenAI, Google, xAI, Stripe, npm, PyPI, Slack, SendGrid and Hugging Face tokens, JWTs, bearer and basic credentials, URLs with a password, `SECRET=`/`TOKEN=`/`PASSWORD=` style assignments and `--password value` flags with `[redacted:<kind>]`, and a conservative high-entropy fallback next to secret-like words. Every rule cites its source, and it runs in linear time on adversarial input.
- The Claude Code and Codex hooks now tell the daemon the CLI's own session id and transcript file (`session_id`, `transcript_path`), so peek reads the exact file. The daemon stores them with the session. Adapters gain an optional `transcript` member; a CLI without it is not peekable.
- New tickets: a worker raises a question to the orchestrator (or a named session) and gets the answer without you relaying it. The daemon has a `tickets` table (migration `006_tickets`) and the methods `ticket.create`, `ticket.answer`, `ticket.list` and `ticket.cancel` (`packages/protocol/PROTOCOL.md` sections 5 and 6.4.1). A ticket is `open`, `answered`, `cancelled` or `expired`; a question expires after 24 hours and the asker is told. A new ticket reaches its target as an urgent, framed `question` message, so it arrives through the usual delivery tier; the answer reaches the asker as an `Answer (ticket ...)` message. Only the addressed session (or the current orchestrator, for a ticket sent to the role) or the person can answer, never the asker.
- New MCP tools `ask`, `answer` and `tickets`. `ask(question, choices?, to?, wait_seconds?)` returns a ticket id at once, or with `wait_seconds` (up to 120) waits for the answer and returns it; when the wait runs out the answer comes later as a message. The descriptions tell a worker to ask instead of guessing, and the orchestrator to answer open tickets before assigning new work. Codex ends tool calls after 60 seconds by default, so keep `wait_seconds` at 50 or less there.
- New `conveno tickets [--open]` and `conveno answer <ticket> <text>`, so a person can answer too. `conveno status` shows how many tickets are open.
- New, **experimental**, off by default: a permission relay. `conveno permissions relay on <session>` lets the orchestrator allow or deny the tool permission prompts of one worker started by `conveno spawn` or `spawn_session`. Claude Code and Codex run a `PermissionRequest` hook when they are about to ask. The default `conveno init` does not add it: the first `conveno permissions relay on <session>` shows the diff and adds it with the same backup and manifest as init (so `conveno uninstall` removes it), and `conveno init --with-permission-relay` adds it up front. The hook prints nothing until the relay is on for a session, and `conveno doctor` shows `permission relay: not installed (optional)`. It is never available for a session you drive, every call outside the worker's repo, with network use, with credential access, elevated rights or an unreadable shell construct stays with the CLI's own prompt, and the CLI's prompt takes over when the orchestrator does not answer in about 80 seconds. Copilot's `permissionRequest` hook fires before its rules engine, and Cursor's `preToolUse` fires for every tool call, so neither is used. SECURITY.md has the threat model.
- `conveno uninstall` also removes the `PermissionRequest` hooks. New daemon methods `permission.relay` and `permission.request`. `@conveno/core` gains `classifyPermission` (the deny-list) and `relayPermission` (the hook side).
- The protocol `Ticket` now has `toSession`, `kind`, `answerMessageId`, `expiresAt` and the `expired` status; `answeredBy` can be `human`. `ticket.create` takes `to`; `ticket.answer` takes no `sessionId` when a person answers.
- New `conveno login`, `conveno logout` and `conveno account`. `login` runs the OAuth device flow (RFC 8628): it prints a code and a link, opens your browser, waits for you to approve, and saves the tokens in `account.json` in the data dir, readable by you only. `account` shows your plan and trial. An account is only for Conveno Pro; the local mesh works without one, and nothing in 0.1.x sends anything unless you run `conveno login`.
- `@conveno/core` gains `account.ts`: the token file (`readAccountTokens`, `writeAccountTokens`), the access-token refresh (`currentAccessToken`) and the device-flow calls. The relay's client reads its token through `currentAccessToken`. The token contract is in `packages/protocol/PROTOCOL.md` section 9.
- New adapters for the Cursor CLI (`cursor-agent`, also `agent`) and GitHub Copilot CLI (`copilot`). `conveno init` finds them, registers the `conveno` MCP server and adds hooks that deliver waiting messages. Cursor: `~/.cursor/mcp.json`, `~/.cursor/hooks.json` (`sessionStart` and `postToolUse`, so a message arrives after the agent's next tool call), and an `Mcp(conveno:*)` allow rule in `cli-config.json` so `cursor-agent -p` can call the tools. Copilot: `~/.copilot/mcp-config.json` and its own hook file `~/.copilot/hooks/conveno.json` (`sessionStart` and `userPromptSubmitted`). Both honor the CLI's config-directory variables where they exist (`CURSOR_CONFIG_DIR`, `COPILOT_HOME`). The package READMEs say what is live-verified and what is read from the docs only.
- The daemon now reports the `next_turn` delivery tier for Cursor and Copilot sessions, so a sender is told the message arrives at the next turn rather than only through the inbox tool.
- New `conveno spawn <cli>` starts a worker session of Claude Code, Codex, OpenCode, Cursor, Copilot, Antigravity or Grok with a first task, and prints its name once it registers (`--cwd`, `--name`, `--task` or `--task-file`, `--headless`, `--yes`). By default the real CLI opens in a new terminal: Windows Terminal or a new console window on Windows, Terminal.app or iTerm2 on macOS, a tmux window or the first available terminal emulator on Linux. With no terminal to open it says so and suggests `--headless`, which runs the CLI's one-shot mode detached with its output in `<data dir>/logs/spawn/<name>.log` (readable by you only). The flags for each CLI are in `packages/core/src/spawn/table.ts`, each with the documentation or source it comes from.
- New MCP tool `spawn_session` does the same for an agent: a CLI from a fixed list, a folder inside your home folder, a name, a task and `headless`, and nothing else. It returns the new session's name once it registers. The new session records the session that asked as `spawnedBy` (its `spawnDepth` is one more), which other features read to tell a worker from a session you started yourself.
- Spawning is guarded: the CLI must be installed, the folder must be inside your home folder unless you pass `--cwd` yourself, at most 8 spawned sessions run at once (`CONVENO_SPAWN_MAX`), spawns cannot chain more than 3 deep, and `conveno spawn` asks first unless you pass `--yes`.
- A spawned session learns its name and spawner from a small record in `<data dir>/spawn/`, matched to the new session by process ancestry, so it works for CLIs that do not pass environment variables on to their MCP servers. The task travels in a launch file that the new terminal deletes as it starts, so it never appears on a command line.
- `session.register` and the session view gain `spawned` (default false), true for every session started by `conveno spawn` or `spawn_session`, by a person or an agent. `spawnedBy` still names the requesting agent. `conveno status` marks such sessions `spawned`. The daemon database gets a `spawned` column (migration `003_spawned`).
- `conveno spawn-run <launch file>` is what a spawned terminal runs. It is not for people.
- Antigravity CLI (`agy`) and Grok (xAI's `grok`, from grok-build) are supported. `conveno init` registers the MCP server for both. For Antigravity it also adds the permission `mcp(conveno/*)` and a `conveno` hook in `~/.gemini/config/hooks.json` (`SessionStart` and `PreInvocation`) that delivers waiting messages as an injected system message before each model call. Grok has no hook that can add text to a prompt, so its messages come through the `inbox` tool; `init` adds the MCP server and an allow rule for its tools to `~/.grok/config.toml` (`$GROK_HOME` is honored).
- Auto mode: a session can take messages the way it takes a prompt queued while it is busy. When its turn ends, the waiting messages become its next prompt, and an idle Claude Code or OpenCode session is woken when a message arrives. Nobody has to type "check your inbox". A session Conveno spawned starts in auto mode; any session the orchestrator sends work to switches to it, unless you set it yourself. Other sessions' messages never switch it on.
- `conveno auto on|off|resume [<session>]` and `conveno auto limit <n|default> [<session>]` change it. Without a name it changes the session it is typed in (for example `! conveno auto on` in Claude Code). `conveno auto` alone lists the sessions with their state.
- Claude Code: new `Stop` hook. In auto mode it returns `decision: "block"` with the waiting messages, so Claude continues with them; it never blocks while `stop_hook_active` is set. New background listener on `SessionStart` and `Stop` (`conveno hook claude Listen`, an `asyncRewake` hook) that exits 2 with the messages to wake an idle session. It stops on its own when Claude Code exits, the session goes offline, or the next turn arms a new one, and after at most a day.
- Codex: new `Stop` hook with `decision: "block"`, which Codex runs as a continuation prompt in the same turn. Codex cannot wake an idle session, so a Codex session in auto mode gets messages at the end of its current turn or at the next prompt.
- Cursor CLI and Copilot CLI: auto mode at the end of a turn. Cursor gets a `stop` hook that answers `followup_message` after a completed turn (with `loop_limit: null`, so Conveno's auto-mode limit applies instead of Cursor's cap of 5); Copilot gets an `agentStop` hook that answers `decision: "block"`, and its `userPromptSubmitted` hook now marks the turn started. Neither can wake an idle session. Run `conveno init` to add the hooks.
- OpenCode: `conveno init` installs a plugin, `~/.config/opencode/plugins/conveno.js`, that sends waiting messages when a session's turn ends and wakes idle sessions. The file differs by version: on 1.x it uses the SDK on `session.idle`; on 2.x it is a server plugin that listens for `session.execution.*` events and sends with `ctx.session.prompt`, because 2.4.3 does not deliver `session.idle` or `session.status` to plugins. Run live against OpenCode 2.4.3: it woke an idle session and continued a busy one. `conveno uninstall` deletes it. On 2.x all terminals share one background server, so automatic delivery works only while a single folder has a Conveno session there; with several, messages stay in the inbox.
- OpenCode 2.x: the MCP config was already right (`mcp.servers.conveno`); checked live on 2.4.3, where the server connects and the model calls its tools. `opencode mcp list` can print "No MCP servers configured" on its first run after the background server starts; it is a race in OpenCode, and the second run shows `conveno  connected`. The adapter README has the evidence.
- Peek reads OpenCode 2.x sessions (`session_v2`, `session_message` and `session_part` in `opencode.db`) as well as 1.x, from the same data directory on Linux, macOS and Windows. Tests use synthetic databases.
- The reference library pins OpenCode to v2.4.3 (`opencode`), with the last 1.x release kept as `opencode-v1`.
- One limit on auto mode, on by default: 20 automatic turns per session in any rolling hour, and a chain of automatic turns with no person in between (sessions answering each other) stops after 20 as well. Either pauses the session, "paused by limit". `conveno auto resume` lifts it any time; the orchestrator's new `resume_auto` tool can once per hour per session. `conveno auto limit <n|default>` changes it for one session, `CONVENO_AUTO_LIMIT` and `CONVENO_AUTO_WINDOW_MINUTES` for the daemon.
- Tasks from the orchestrator to a session in auto mode are framed as tasks: still not from the user, kept within what the user allowed that session, with a list of things not to do. Every other message keeps the not-from-the-user notice. The trust model is in `packages/protocol/PROTOCOL.md`, section 8.1.
- `conveno status` and `list_sessions` show each session's auto state and unread count. `conveno doctor` shows, per CLI, which delivery works: next turn, end of turn, idle wake, or inbox only.
- `message.send` now reports `live` for a session in auto mode that can be woken, and the `send` tool says the message becomes its next prompt.
- Protocol: new methods `session.setAuto`, `turn.start`, `turn.end` and `turn.wake`; `session.register` takes `auto`; sessions carry `auto`, `autoPausedAt`, `autoPausedBy`, `autoLimit` and `unreadCount`. All additions are optional, so `conveno/1` stays.
- `conveno hook` lets a listener hook run past the 2 second budget and exit 2. Every other hook still prints nothing on failure and exits 0.
- Antigravity and Grok: auto mode at the end of a turn. Antigravity gets a `Stop` hook in the `conveno` entry of `~/.gemini/config/hooks.json` that answers `{"decision":"continue","reason":...}` after a turn that ended on its own (`model_stop`, no error), and does nothing while background tasks run (`fullyIdle` false). Grok gets a `Stop` hook in its own file, `$GROK_HOME/hooks/conveno.json` (default `~/.grok/hooks/conveno.json`), that answers `{"decision":"block","reason":...}` at a genuine turn end (`end_turn`) and only records the session-end fire. Both go through the same end-of-turn helper as Cursor and Copilot, so the single auto-mode limit applies, and neither can wake an idle session. Grok stays `inbox` for the next turn, since its hooks cannot add text to a prompt. `conveno doctor` shows Grok as `end of turn`. Run `conveno init` to add the hooks. The daemon now reports the `next_turn` tier for Antigravity sessions.
- `conveno uninstall` keeps a list or object that was in a config file before the install. `dropFromList` took an empty `"stop": []` that the user already had for one Conveno made, and removed the key. When a file changed after `init`, uninstall now reads the backup, finds which lists and objects existed (`existedBefore`) and leaves them, empty if need be; adapters take the backup text as `uninstallPlan(env, baseline)`. Without a backup, an emptied list is still taken to be Conveno's own. Installing into an empty `[]` or `{}` no longer reflows the rest of a one-line file: the new item is written in the file's own layout.
- A hook now delivers nothing when the session that owns its host process belongs to another CLI, and the messages stay queued. Grok loads `~/.claude/settings.json`, so Claude Code's hooks ran inside Grok sessions and took messages Grok then discarded.
- New `conveno spawn <cli> --acp` drives a worker through the CLI's Agent Client Protocol server instead of hooks: `opencode acp`, `copilot --acp --stdio`, `agy acp`, `agent acp` (Cursor), `grok agent stdio`, and for Claude Code and Codex the ACP adapters `claude-agent-acp` and `codex-acp` (installed separately). A `conveno acp-host` process per worker sends the first task as a prompt, registers the worker as a normal session (`spawned`, `spawnedBy`, delivery tier `acp`), and prompts it with each message the moment it is idle, or right after the current turn, under the auto-mode limit. This wakes idle Codex workers too. The task is optional: a worker can start idle and wait for messages. Conveno's MCP server is passed to the agent in `session/new`, and acts as the host's session.
- ACP workers deny tool calls that need approval unless the access preset covers them; allowed calls are answered "allow once". An agent may only allow `read`, `search` and `think` through `spawn_session`. Denials are reported to the spawning session after the turn.
- `--headless` now uses ACP when the CLI's ACP server is installed, and the one-shot mode otherwise; `--one-shot` keeps the one-shot mode.
- New `conveno attach <worker>` follows an ACP worker's prompts, answers, tool calls and permission answers (read-only), from a 200-entry log in `<data dir>/acp/<name>.turns.jsonl`. New `conveno stop <worker>` stops a background worker: an ACP worker sends `session/cancel`, ends its CLI's process tree, tells the spawner and goes offline. A worker whose ACP server exits or crashes does the same, and the message names the exit code.
- `conveno peek` and `peek_session` work for every ACP worker, whatever its CLI: the host reports its turn log with `session.setCliInfo` and the daemon reads it. Turns are redacted with `@conveno/redact` before the host keeps or writes them, so `conveno attach` shows no secret either.
- `conveno doctor` lists, for each installed CLI, whether `conveno spawn --acp` can drive it. For Claude Code and Codex it names the adapter to install (`@agentclientprotocol/claude-agent-acp`, `@agentclientprotocol/codex-acp`). Conveno installs nothing itself.
- `spawn_session` takes `mode` (`visible`, `headless` or `acp`).
- Protocol: `session.register` takes `acp`; section 6.8 of `packages/protocol/PROTOCOL.md` describes ACP workers. `conveno/1` stays.
- New dependency of `@conveno/cli`: `@agentclientprotocol/sdk` 2.12.0 (Apache-2.0, the official ACP library; about 720 KB to download), loaded only by `acp-host`, `attach` and `stop`.
- Conveno Pro: sessions on two or more of your machines see and message each other through an end-to-end encrypted relay. `list_sessions` and `conveno status` show the other machines' sessions with the device name, and `send` reaches them by name or id. The relay (`relay.conveno.dev`, a Cloudflare Worker with one Durable Object per account, `packages/relay`, AGPL-3.0) sees only ciphertext and routing metadata. It needs a Pro login (`<data dir>/account.json`, written by `conveno login`).
- `conveno devices` lists your devices and the device list's head hash, to compare across machines. `conveno devices pair` on a device you use and `conveno devices join` on the new one pair them: each shows its own 8-digit code, and you type each device's code into the other one; three wrong codes stop the pairing. `conveno devices revoke <name>` removes a device for good: the relay closes and refuses it, and the account service ends its login. `conveno devices rename <name>` names this one. `conveno relay status` shows the connection and the other devices. `conveno status` shows the relay state in its first line.
- The relay keeps the device list and accepts only changes that extend it, from a device in it, so the list has one history and a revocation cannot be undone or raced past. Each envelope carries the sender's list head, so a relay that shows devices different lists is caught. If a device's list is not part of the relay's, or another device's envelope does not fit it, `conveno devices` and `conveno relay status` warn loudly and exit 1, and the device sends nothing until you run `conveno devices accept <head>` with the head shown on a device you trust.
- Access tokens carry the relay device id the login is bound to (`did`), and the relay accepts a connection only for that device. The account service has one new endpoint, `POST /api/device/bind`. There is no revoke endpoint: when the relay stores a list that revokes a device, it tells the account service, which ends that device's login.
- If no device you trust is left (for example a stolen device revoked yours), reset your devices on the account page after a fresh sign-in. Every other login is signed out, bound to a device or not, and the relay forgets the device list and refuses older tokens; each device warns, and you sign it in again, run `conveno devices reset` and pair it again.
- The relay sends the device list only to its members (other devices get its head and length), holds a listed device to the key the list gives it, checks who publishes a list before it verifies signatures and then verifies only the new entries, and routes a pairing broadcast only from a device outside the list to its members.
- Messages between devices are sealed with HPKE (RFC 9180, auth mode, X25519, HKDF-SHA256, ChaCha20Poly1305) and signed with Ed25519, with replay protection. The device list is a signed hash chain that only your devices can extend. Each machine's keys are in `<data dir>/device-key.json` (mode 0600). The threat model is in `SECURITY.md`, the wire format in `packages/protocol/PROTOCOL.md` section 7.
- Sessions on another machine are listed as `<device>:<session>` with a local id, so they never collide with local ones. A message from one is checked against the sessions that machine publishes, whatever the message claims. A message to a session on another machine that went away comes back to the sender as a `system` message (`message.bounced`) with a fixed reason, and only for a message the sender really sent.
- The relay limits what one device may queue for another (100 envelopes, 8 MiB), drops the queue of a device that has not connected for 30 days (its id keeps its key), and accepts only EdDSA access tokens with a `kid` and no foreign `typ`. The daemon acknowledges an envelope only after it stored it.
- New daemon methods `relay.status` and `devices.*` (see `packages/protocol/PROTOCOL.md` section 6.4). Sessions have two new optional fields, `remote` and `deviceName`.
- GitHub Copilot CLI and Cursor CLI support, completely: their adapters, installers, hooks, the Copilot idle-wake extension and its `copilot-idle-wake` option, ACP and spawn entries, compat checks, docs and the `copilot` and `cursor` CLI kinds. A session registering with either kind is now rejected. Conveno is not in production, so there is no migration.

## 0.1.1 (2026-11-30)

Fixes from the first run of 0.1.0 against the real Claude Code, OpenCode and Codex on Windows, and a command to remove stale sessions. It went out first as release candidates `0.1.1-rc.1` to `0.1.1-rc.3` on the npm dist-tag `next`.

- New `conveno forget` removes offline sessions from the list. Give it names or `*` patterns (`conveno forget 'conveno-real-*'`), or `--offline` for every offline session, optionally with `--older-than 30m`, `24h` or `7d`. It shows what it will remove and asks, `--yes` skips the question, and without a terminal it exits 2 unless `--yes` is given. `--dry-run` changes nothing. A running session is never removed and is listed as skipped. Removing a session deletes the messages queued for it; messages it sent stay with the receivers. Before, the only way to clear stale sessions was to edit `conveno.db` by hand. It is the daemon method `session.forget` (see `packages/protocol/PROTOCOL.md`); there is no MCP tool for it, because one agent should not remove other sessions.
- The daemon now also forgets an offline session whose working directory or repository root has been missing for 5 minutes, such as one in a deleted temporary repo. A session with unread messages, or whose host process still runs, is kept. The rules are in `packages/daemon/README.md`.
- `conveno doctor` no longer says a CLI is "missing the MCP server" when the entry exists but is out of date. After upgrading from 0.1.0, Codex has the server entry and lacks only the new `default_tools_approval_mode` line. Doctor now shows `needs update` for that part and says to run `conveno init`, which changes only the lines that differ. `not configured` is kept for a part that is not set up at all. Adapters now report which part (`mcp` or `hooks`) and whether it is an `add` or an `update`, so doctor no longer reads the description text.
- When a command or an MCP server starts the daemon, the daemon's stdout and stderr now go to `<data dir>/logs/daemon-start.log`. If it exits before it listens, the start fails at once and the error shows that output, instead of waiting out the timeout with nothing to inspect. The wait for a slow first start is now 10 seconds instead of 3, since a first start on Windows with antivirus scanning the new files can take longer than 3 seconds.
- The real-CLI check forgets its own `conveno-real-*` sessions before it stops the daemon, and the cleanup of an interrupted run does the same for the run it finds.
- Conveno is now one npm package, `@conveno/cli`. The protocol, core, client, daemon, MCP server, brand and adapter code is bundled into it, and the daemon is `dist/daemon.js` inside it. Install and upgrade as before with `npm i -g @conveno/cli`. The nine other `@conveno/*` packages published with 0.1.0 (`protocol`, `core`, `client`, `daemon`, `mcp`, `brand`, `adapter-claude`, `adapter-codex`, `adapter-opencode`) are no longer published and will be deprecated; they were never meant to be installed on their own.
- The release workflow publishes with npm trusted publishing and provenance, with no stored npm token.
- Unexpected errors in the daemon are now written to `<data dir>/logs/daemon.log` (readable by you only, rotated at 1 MiB), and the error message names that file. Before, it pointed at a log that did not exist.
- The security policy now names its contacts and supported versions, and says the daemon's auth token is created once and kept until deleted, not renewed at each boot.
- Releases now publish a prerelease version such as `0.1.1-rc.1` to `next` and only a plain version to `latest`. The release workflow derives the tag from the version and fails if it disagrees with the git tag.
- Fixed `conveno init` failing with "internal error" in a colour terminal, right after you confirm. The prompt arrow and the separator, arrow and rule glyphs had no colour in the brand tokens, so painting them threw. They are now quiet grey, as the terminal spec says. `conveno status` hit the same bug when it printed its separator. The `--yes` path and piped output never painted them, which is why only an interactive terminal failed.
- An unexpected error now shows its message instead of "internal error", and writes the full stack to `<data dir>/logs/<timestamp>-error.log` (readable by you only), and prints that path.
- `conveno status` crashed in a colour terminal when the daemon was running, for the same missing-colour reason as `init`. Fixed by the same change. A new test runs every command with colour on, at 16, 256 and true colour, with the terminal width missing or zero (Conveno does not read the width).
- Agents now use the Conveno tools when you ask about other sessions. The MCP server sends instructions in its initialize result, and the `whoami` and `list_sessions` descriptions say when to call them. Before, Codex answered "can you see my OpenCode session?" from general knowledge without calling `list_sessions`. Whether the instructions reach the model depends on the CLI.
- `conveno status` lists only online sessions. A footer says how many offline ones are hidden, and `conveno status --all` shows them. The `list_sessions` tool already left offline sessions out unless asked.
- The daemon deletes old offline sessions sooner: after 24 hours (was 7 days), or 5 minutes once a newer live session has the same name, CLI and repo. A session with unread messages still keeps them for 7 days, so mail sent to a closed session is not lost. The rules are in `packages/daemon/README.md`.
- Codex can now call Conveno's tools in `codex exec`. `conveno init` sets `default_tools_approval_mode = "approve"` on the `conveno` server in `~/.codex/config.toml`, for that server only. Before, Codex asked for approval it had no way to get and blocked every call. `conveno uninstall` removes it with the rest of the entry.
- `conveno doctor`, `status`, `daemon start`, `daemon status` and `mcp` now give a fix that matches the cause. When the socket path is too long, they say to set `XDG_RUNTIME_DIR` to a shorter directory instead of telling you to run `conveno daemon start`.
- Only `daemon start` and the MCP server start the daemon. A test now checks that `status`, `doctor`, `daemon status`, `daemon stop`, `hook`, `init` and `uninstall` do not.
- The real-CLI check cleans up after a run that was killed. It leaves a marker file before `init`, removes it after `uninstall`, and offers to run `daemon stop` and `uninstall --yes` if it finds one at the start.

## 0.1.0

First release.

- A local daemon, started on demand, that lets AI coding sessions on one machine find each other and exchange messages.
- An MCP server with eight tools: `whoami`, `list_sessions`, `send`, `inbox`, and more.
- Setup for Claude Code, Codex and OpenCode through `conveno init`, which shows each change first, backs up every file it edits and can be undone with `conveno uninstall`.
- `conveno status` and `conveno doctor` to see sessions and check the install.
- Claude Code and Codex get messages at the next prompt through hooks. OpenCode reads them through the `inbox` tool.
