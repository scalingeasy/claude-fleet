# Claude Fleet, the desktop app

One window that shows every Claude Code session open on this computer: a summary that moves from session to session, one dot per session, a card for each, and a bar to write to the one you pick. It reads the same files the Fleet plugin reads, so nothing has to be set up twice.

It is a standalone app for Mac and Windows. It does not need the Claude desktop app, only Claude Code itself.

## Download and install

The installers are built by GitHub on every change to this folder. Open the repository's **Actions** tab, pick the newest green **Desktop app** run, and download from **Artifacts** at the bottom of the page:

- `claude-fleet-macOS`: holds two `.dmg` files. Take `arm64` for a Mac with Apple silicon (M1 or newer), `x64` for an Intel Mac.
- `claude-fleet-Windows`: holds one `.exe` installer.

The builds are not signed with a paid Apple or Microsoft certificate, so each system warns once:

- **Mac**: open the `.dmg`, drag Claude Fleet to Applications, then right-click the app and choose Open. If macOS still refuses, go to System Settings, Privacy & Security, and click Open Anyway.
- **Windows**: run the `.exe`. On the blue SmartScreen box click More info, then Run anyway.

## Updating

The app checks the repository for a newer `index.html` when it opens and every half hour. When there is one, an **Update to …** button shows at the top right; pressing it fetches the new page and reloads, with nothing to reinstall. The page is fetched only from `app/index.html` on the `desktop-app` branch of this repository (change `UPDATE_URL` in `main.js` when the app moves to `main`), so whoever can push there decides what the app runs.

A change to `main.js` or `preload.js` still needs a new installer. Raise `NEEDS_SHELL` in `index.html` and `SHELL` in `main.js` together when the page starts to depend on such a change; older installs then say a new install is needed instead of updating.

To release a page-only change: raise `APP_VERSION` in `index.html`, and push.

## Run it from source

```
cd app
npm install
npm start
```

`npm run dist` builds the installer for the system it runs on, into `app/dist`.

## How it is put together

- `index.html` is the whole interface and all of its logic.
- `preload.js` gives the page access to this computer: files under `~/.claude`, and the commands listed below.
- `main.js` opens the window.

The same `index.html` also runs as a Claude artifact, where the Claude desktop app supplies what `preload.js` supplies here. Opened in a plain browser it shows five sample sessions.

## What it does

| Plugin feature | In the app |
| --- | --- |
| Live count and list of sessions, with where each runs | Yes |
| Start a session (`/fleet new`) | Yes, under New session, in one of three places, remembered: inside Claude Fleet (stays connected to the app, which shows its permission requests), in VS Code (opens the folder with the task filled in), or in a terminal window |
| Brief (`/fleet brief`) | Yes, under Brief; one button posts it to Slack |
| Slack alerts: set, test, turn off | Yes, under Settings |
| Daily update: time, zone, team channel | Yes, as settings; the plugin does the sending |
| Quiet warning after 20 minutes | Yes, on the card; while a command or hook is still running it says running instead, and the alert names it |
| What each session is running | Yes, on its card (the step in hand first, the rest on hover) and in its conversation: the command it waits on, a hook running now (such as checks when a turn ends; found as a shell Claude Code starts, or a script in a hooks folder), an agent, and work going on in the background, including a long command that Claude Code moved there when it ran past its time limit, until Claude Code says it ended. While such work runs after a reply, the card says running, not done |
| Whether gates started from Fleet finish | Yes. A message sent from Fleet runs in a Claude Code that Fleet opens; when Claude leaves gates (or an agent) running after its reply, that Claude Code stays open until they have ended and Claude has taken the outcome up, and messages meanwhile go into it. Stop, pressed twice, stops the gates themselves. They run on when Fleet is updated, closed or quit (see the next row); on Windows closing or updating Fleet does stop them, so the first try is held back and says so |
| What an update does to sessions at work | On a Mac and Linux, nothing: each Claude Code Fleet starts runs on its own, and Fleet takes it back when it loads again, with its gates, the messages on their way and any question it was asking. When Fleet stays closed for more than a quarter of an hour, each finishes what it has in hand and leaves. The pipe and the record this needs are in `~/.claude/fleet/live`, readable only by you, and are deleted when the session ends |
| Long gates that carry on | Yes, once turned on under Settings → On this computer (see Long gates below) |
| Gates that were cut off | Yes: when a session's Claude Code was closed while something ran in the background, its card says "Stopped early" with the name, and its conversation has a Carry on button, which asks Claude to check how far it got and run the rest |
| Toast when a session finishes or needs you | Yes, as desktop notifications |
| Doctor (`/fleet doctor`) | Yes, under Doctor |
| Full conversation of one session | Yes, expand a card (the plugin has no equivalent) |
| A list of every session, and closing a card | Yes: the list is on the left. Closing a card puts the session away without stopping it; it opens again from the list. A closed session can be removed from the list, one at a time or all at once; nothing is stopped or deleted, and it returns if it writes anything new |
| Answer a session, `/fleet tell` | Yes, from the bar at the bottom, by whichever way reaches the live session. A session in a terminal gets the message typed into that terminal (tmux anywhere; Terminal and iTerm on a Mac). A session in VS Code or another editor is opened in its own tab with the message filled in, through the extension's `vscode://anthropic.claude-code/open` link, and you press Enter there; a switch beside the send button runs it from the app instead, as a separate turn the editor shows only after reopening. A session started in the app takes the message straight in |
| Permission prompts | Yes: when that turn wants to do something the project's saved permissions do not cover, the app shows what it is with Allow and Deny, and the session shows as needing you until you answer |
| A summary on each card | Yes: goal, what is done, what is next or waiting. Claude writes it when a session stops (it can be turned off under Settings); otherwise it is put together from the transcript |
| Shell mode | Yes: a line that starts with `!` is run in that session's folder, as you, like Claude Code's own shell mode. Its output shows in the conversation and is handed to the session with your next message |
| Slash commands | Yes: type `/` in the bar for the list Claude Code gives for that session's project, its own commands and the ones in your setup |
| Writing to a session that is working | Yes. If its turn was started from the app, the message goes into that turn and Claude reads it right away: a command it is waiting on moves to the background, where it runs on. In the middle of something that cannot be moved, such as a long answer, **Send now** (Cmd or Ctrl and Enter) breaks that off. If it works in a window of its own that the app cannot type into, the message waits in the conversation, with Edit and Cancel, and is sent the moment the session has finished; Send now there ends the turn in that window, after asking once more, and carries on from the app (the plugin has no equivalent) |
| What Claude is doing right now | Yes: beside the working dots, in plain words, with how long |
| Cards by state | Yes: cards and the list beside them are ordered needs you, working, done. Above the cards, All / Needs you / Working / Done show only that state, each with its count |
| Modes | Yes: Manual, Accept edits, Plan, Auto or Don't ask, picked under the message box next to model and effort, and in New session. Left alone, a session keeps its own mode. Bypass permissions is not offered |
| How big each conversation is | Yes: each card says its context size ("182k context"), and "cache expired" in amber when the next message would send the whole conversation again at full price. The same under the message box |
| Fresh start | Yes: a big conversation's card has a Fresh start button. The session writes a handoff note, and a new session in the same folder starts from it (in Fleet, Terminal or VS Code), named as its next part ("… · part 2") and linked both ways. The note is kept in ~/.claude/fleet/handoffs |
| Where usage went | Yes: in the usage panel, which sessions used the current 5-hour window and why, from the usage Claude Code saves with each reply (agents included). Fleet's own summaries are counted too |
| Plan usage | Yes: a meter at the top right for the 5-hour session and the week. Click it for what is left, when each resets, the week for one model, and extra usage. These are the numbers of `/usage` in Claude Code (the plugin has no equivalent) |
| One message to several sessions, `/fleet all` | Not yet |
| Check-ins (`/fleet status`) | Not yet |
| Send the daily update now | Not yet |

A session is found in three ways. From Claude Code's session register, as the plugin does. On Mac and Linux, from running `claude` processes: each one's folder (and the projects inside it), its start time, the settings folder it was started with (`CLAUDE_CONFIG_DIR`) and, when its command names one, its session. And from any folder you add under Find sessions: every session written to in the last week under it shows, running or not. The second way is what shows sessions opened in VS Code, which leave the register empty.

## Model, effort and permissions

Under the prompt bar you choose the model and effort for messages you send from the app; each card, the list on the left and each reply name the model with its version (see Models). **Settings → Ask me here when any session needs permission** adds one `PermissionRequest` hook to `~/.claude/settings.json`, so requests from VS Code and terminal sessions also show in the app as Allow or Deny while its window is open (Mac and Linux). The session's own prompt still shows; whichever is answered first decides. Turning the switch off removes the hook.

## For projects with a guard

A message you send from the app to a VS Code session, or to a session started in the app, runs as a non-interactive turn. Claude Code does not label those messages as typed by a person, so a project hook that only trusts labelled messages will refuse them. (Messages to terminal sessions are typed into the real terminal and are labelled as usual.)

So that such a guard can recognise them on purpose, the app records every message it sends, before sending it, in `~/.claude/fleet/sent.jsonl`. One line per message:

```json
{"at":"2026-12-08T22:41:07.123Z","sessionId":"…","sha256":"<SHA-256 of the exact text, hex>","chars":212,"app":"claude-fleet 0.3.7"}
```

`sessionId` is empty for the first message of a session started in the app. The text itself is never stored. A guard can accept an unlabelled message when the SHA-256 of its text matches a line written within a few minutes before the message's own timestamp.

This record is a file in your home folder, so it is only as trustworthy as what can write there. A guard that relies on it should also refuse any tool call from a session that touches `~/.claude/fleet/sent.jsonl`.

## Themes

Two themes, under Settings: Paper (the default: flat paper panels outlined in ink, one monospaced face, pastel state pills and a main button on a hard shadow) and Original (glass cards over a moving sky, in the system's own type).

Colours: System, Light, Dark, Night Watch, Galaxy, Ember, Amber, Pine, Mono and Tide. Light and Dark are each theme's own: with Paper, warm paper and near-black ink; with Original, light and deep blue glass. System picks Light by day and Dark at night. The other colours work with both themes; with Paper, each one's panels, pills and main button are worked out from its own colours. Night Watch (searchlights over a night city, bats) and Galaxy (a turning spiral galaxy, drifting rocks, meteors) bring their own scenes to both.

Moving background: On or Off. With Paper and the other colours, the background is the page's own grid, with sparks of charge running along its lines and turning where two cross, or (Paper background: Code) little chips of code travelling the lines the same way, dropping characters as they go. It keeps moving while you type or read, and stops only when Fleet is hidden. Hover a card and the grid under it rises into a row of columns: a wave that peaks under the pointer and follows it across the card, its tallest column topped in the theme's accent, with a ripple that fades as they settle; they sink back when you move away. Paper draws nothing with blur.

In the usage panel, Where it went folds to one line (the biggest user and its share) until you open it; it stays as you left it.

## Demo mode

Settings → Look → Demo mode: Fleet shows made-up sessions, conversations and usage instead of yours, for showing it to someone. Your own sessions keep working behind it: Fleet still reads them every few seconds, out of sight, so a message waiting for a session is sent the moment it finishes, and alerts (Slack, notifications, the count on the Dock icon) still go out. A question a session asks shows in its own window, as usual. The Demo tag at the top opens the switch. It switches in place, both ways; sessions running inside Fleet keep running while the demo shows.

## Pause all

For closing the laptop on the go. Pause all, next to the state filters above the cards, stops every working session before its next step: each one waits there, with nothing left half done, and Resume lets them all carry on where they were. A step already running, like a long check, finishes first; the line next to the button says "Pausing 2 of 3…" until every working session waits, then "Safe to close". A waiting session's card says paused, with how long. Messages waiting for a session to finish are kept until you resume.

It works through one hook in Claude Code's settings (`~/.claude/settings.json`, `PreToolUse`), added the first time you use it, after Fleet asks: before each step a session runs `~/.claude/fleet/pause.sh`, which returns at once unless `~/.claude/fleet/paused` exists, and otherwise waits until it is gone (12 hours at most), leaving a mark in `~/.claude/fleet/held` named by the session. Sessions already running pick the hook up; one that does not, picks it up when restarted. Settings → On this computer removes it. So it works for every session, in VS Code and any terminal, not only ones started from Fleet. Not on Windows yet.

## Models

Wherever a model is picked, it is named with its version: Opus 5.6, not Opus. That is in New session, under the message box, in Fresh start, and under Settings for the model that writes summaries and the brief.

- **Current** is what your Claude Code offers for your account, as it says itself: Fleet asks it once when it starts, again when New session opens after ten minutes, and after a switch of account. No prompt is sent, so nothing is spent. A session in VS Code runs VS Code's own Claude Code, which can be another version, so its list is asked for separately.
- **Earlier versions** are picked by their full name, such as `claude-opus-5-5`. If your account cannot use one, Claude Code refuses it and Fleet says so.
- The first line is what runs if you pick nothing: your default (or the project's, when its `.claude/settings.json` sets one), or the session's own model.
- Effort lists the levels that model has, with the one it starts at first.
- When your Claude Code is too old for the newest models, New session says which version they need, with a button to update it (see Updating Claude Code).
- A session started in Fleet changes model and effort from your next message on, without starting again. If the change is refused, the message is held back rather than sent to another model.
- VS Code, and a terminal on Windows, are opened by a link that carries only the task. They choose the model themselves, so the pickers are off for them. A session running in a terminal takes `/model` typed there or sent from Fleet.

Each version keeps its own cache, so moving a long conversation from Opus 5.5 to Opus 5.6 sends all of it again once; the context note under the message box says so before you send.

## Updating Claude Code

Claude Code updates itself only while it is used in a terminal, and VS Code brings a copy of its own, so the one Fleet runs can fall behind if you mostly work in VS Code. When a newer one is out, an **Update Claude** button shows at the top right, where this app's own update shows (that one comes first). Hover it for the versions and the models it brings; click it to update. Settings → On this computer says which version you have, with **Update now**, and can **keep Claude Code up to date by itself**, which waits until no session is working.

- It runs Claude Code's own command, `claude update`, or `brew upgrade --cask` for a copy Homebrew put there. Nothing needs Terminal; if it fails, the button says why and a click tries it in Terminal.
- On the slower "stable" channel, which Homebrew's `claude-code` follows too, a new model can need a version that channel does not have yet. Then the button runs `claude install latest`, which moves you to the latest channel. The button's hover text says so first.
- VS Code, Cursor and Windsurf keep their own copy up to date. Fleet offers to update it only when it is too old for the newest models, with the editor's own `--install-extension anthropic.claude-code --force`; the editor uses it after Restart Extensions.
- Sessions that are open go on with the version they started with. New ones, and Fleet's own messages, use the new one.
- To know the newest version Fleet reads one small file from `downloads.claude.ai`, where Claude Code looks too (or the npm registry when that cannot be reached): a little after it starts, then every two hours. Nothing about you or your sessions is sent.

With no Claude Code installed on its own, Fleet uses the copy inside VS Code.

## Work and Personal tabs

Two accounts, both signed in and working at the same time. Click the account at the top right, then **Work and Personal tabs**. Name the two (Work is the account in use now), press Make the tabs and sign in, and sign in with the other account in the browser. The tabs then stand at the top left.

- Each tab shows only its own account's sessions, usage, summaries and brief. What you start or write in a tab goes to that account. A half-written message stays with its tab.
- The tab you are not looking at works on. A dot on it says something is working there; a brighter one, that something needs you. Alerts and permission requests from both still reach you, with the tab's name.
- Sessions already here stay in the first tab. To move one, open it once it is closed everywhere else, and press **Move to Personal** beside Tab.
- VS Code uses the first tab's account, so the second tab starts sessions in Fleet or in a terminal.
- The second tab starts with your permission rules and nothing else of the first: not its hooks, plugins, keys or MCP servers. **Use the same instructions and skills in both** links your CLAUDE.md, rules, skills, agents and commands to it.
- Its × in the panel removes the tab. The chats and the sign-in stay, and a new tab of the same name brings them back.

How: the second account has a settings folder of its own, such as `~/.claude-personal`, and Claude Code runs with `CLAUDE_CONFIG_DIR` set to it. This is the way Claude Code's documentation gives for two accounts at once; the sign-in is kept in the Mac's Keychain, apart from the first. `~/.claude/fleet/spaces.json` holds the names. If your browser is signed in to claude.ai as the first account, it offers that one: Fleet says so when both tabs end up on the same account.

## Accounts

The chip at the top, next to the plan meter, says which Claude account sessions use: your Claude Code sign-in (by the start of its email), or a saved account by its name. Click it for the panel.

- **Use an account**: click it in the list. That is all: sessions you start from then on use it, and so do Fleet's own messages (a Claude Code process started in Fleet and idle is closed, so its next message runs under the new account). A session that is already open in VS Code or a terminal may keep its old account until you close it and open it again.
- **Add account**: Claude Code keeps only one sign-in per computer, so each other account is kept as Claude Code's own long-lived code, from `claude setup-token`. In your browser, sign in to claude.ai with the account to add; click Get a code (Terminal opens, the browser asks you to approve); copy the code Terminal then shows, paste it, name it, Save. The code lasts a year. It needs a Pro, Max, Team or Enterprise plan.
- **Sign in / Change sign-in**: opens Terminal with `claude auth login`, which signs Claude Code in in your browser. The chip follows by itself. Claude Code is signed in to one account at a time, so this replaces the one signed in now; that one stays in the list, as "Signed in here before", and a click on it signs in to it again (its email filled in). The × forgets it. Fleet remembers each account it sees signed in, from 0.3.70 on.
- **Sign in with** (on a Mac): which browser Get a code and Sign in open: Safari (the default here), Chrome, or your default browser. Useful when your usual browser is signed in to another Claude account. Fleet runs the command with `BROWSER` set to a two-line script in `~/.claude/fleet` that opens the address in that browser. If another browser opens anyway, copy the link Terminal shows and paste it into the right one.
- **Sign out**: `claude auth logout`, after Fleet asks. Saved accounts stay.
- Each account's session and week usage shows under its name, read when the panel opens.

How: a saved account's code is kept in your Mac's Keychain (elsewhere in `~/.claude/fleet/account-codes.json`, which only you can read), never in Fleet's own storage. `~/.claude/fleet/accounts.json` lists the names, with a fingerprint of each code, not the code. Using one writes its code into Claude Code's user settings, `~/.claude/settings.json`, as `env.CLAUDE_CODE_OAUTH_TOKEN`, which is where Claude Code reads it for every session, VS Code's included; Fleet then makes that file readable only by you. Going back to your sign-in takes it out again. Mind that while a saved account is in use its code is in that file in plain text, so don't share or sync the file then. While a saved account is in use, Remote Control and claude.ai connectors don't work (Claude Code's own limit for these codes); MCP servers set up on this computer still do. Chats are files on this computer, so switching accounts never hides one.

## Keep awake

Settings → On this computer → Keep the Mac awake while sessions work. Sessions only work while the computer is awake; with this on it does not go to sleep by itself while a session is working (one waiting because you paused does not count), and sleeps as usual once none is. On: the screen can still turn off. On, screen too: it stays on. It runs `caffeinate -i` (with `-d` for the screen) on a Mac, `systemd-inhibit` on Linux, waiting on Fleet's own process so it ends with the app. Closing the lid still puts a Mac to sleep.

On, lid closed too (Mac only): the Mac goes on working after you close it, until no session or gate has worked for two and a half minutes, the battery is down to 15%, or Fleet has gone; then the setting is put back and it sleeps. Only one system setting stops a closed Mac from sleeping (`pmset disablesleep`) and changing it takes an administrator, so the first time the Mac asks for your password. That adds one line to the sudo rules, in `/etc/sudoers.d/claude-fleet-lid`, that lets your account switch that setting and nothing else; "Take back the lid permission" removes it. Leave a closed Mac that is working on a table, not in a bag: it gets warm. Not on Windows yet.

## Long gates

Settings → On this computer → Long gates carry on. It puts one rule file in `~/.claude/rules/claude-fleet-gates.md`, which every session opened from then on reads, in VS Code and terminals too: a project's gate, or any long list of checks, is run through `~/.claude/fleet/gate.sh`, with one step per line in a file. The gate then

- runs on its own: closing the session, its editor or Fleet does not stop it, and running the same command again shows how it goes, or its result;
- keeps each step that passed, for 12 hours and only for exactly the same code (the content of the whole git working folder and its .env files), so a gate that was cut short, by a restart of the computer for example, carries on from the step it was at, and after a fix every step runs again;
- runs a step again by itself when it failed and the computer slept or the connection went in the middle of it, waits for the internet first when there is none, and ends a step left hanging after a sleep;
- keeps a Mac from going to sleep by itself while it runs;
- runs checks that only read the code, such as lint, types and unit tests, at the same time (lines that start with `with:`, up to four together and never more than half the processors). One that fails beside others is run once more by itself before it counts as failed;
- ends and repeats a step that has done nothing at all for 20 minutes.

Its card shows the step it is on and, once its steps have run before, about how long is left. Afterwards the session's panel says how the last gate went and which steps took the longest. The runner itself adds a fraction of a second to a step. While a gate, a test, a build or any longer command runs, Fleet's moving background and the light on the cards stand still, so the computer is the work's. Stop, pressed twice, stops it. With this on, a session running in Fleet whose Claude Code gave up because the connection was gone is told to carry on once it is back (six times an hour at most); one running in VS Code or a terminal has to be told by you. What a gate said is in `~/.claude/fleet/gates`, deleted after a week. Not on Windows yet.

## Resting

When Fleet is not the window in front (for 5 seconds), or nobody has touched it for 90, nothing on it moves: the moving background stops and its canvas gives back its memory, the working dots and bars hold still, the spotlight stays put, and sessions are read every 9 seconds instead of 3 (plan usage every 10 minutes). A window that keeps drawing keeps a laptop from saving power even when nobody looks at it. Cards still change as sessions do, and it all moves again the moment you touch the mouse or keyboard or come back to it. Measured at rest with three sessions working: processor use from about 53% to about 3% of one core on the test machine (which draws without a graphics chip, so the numbers are higher than on a Mac), memory from 811 to 701 MB.

While minimized, Fleet still reads your sessions every 30 seconds at most (a minute when it has been minimized a while), so waiting messages are sent and alerts go out, without drawing anything.

Memory: only the six conversations read most lately are kept (a long one takes a few MB, and each card's summary reads one); a session started here gives back its Claude Code process (a few hundred MB) after 10 idle minutes (never while it has work running in the background), and its next message runs it again as a turn from here; the background's canvas is not kept while nothing moves on it.

## Speed

A conversation only draws the messages that are new or changed, so a long one stays smooth while the session writes. The message box sizes itself, without measuring on every key. Animations move by transform and fade only, and stop while they are hidden behind a conversation or a tool. The moving background draws 30 frames a second and asks the screen for no others, so a 120 Hz screen does not wake the page 120 times a second for it. The columns under a hovered card have a small canvas of their own, drawn on every frame the screen shows while they move and not at all once they are still. Hovering a card updates only the spotlight, not the whole page, and rows that did not change are not made again. Report a problem says how long drawing the page usually takes.

## Dot colours

- Flashing blue: working
- Steady green: done
- Steady amber with a ring: needs your input
- Grey: state unknown

## What it reads and writes

- Reads `~/.claude/sessions/*.json` and the tail of each transcript under `~/.claude/projects/`.
- Reads and writes `~/.claude/fleet/slack-webhook`, `team-webhook` and `daily.json`, the plugin's own settings files.
- With Pause all on, adds one `PreToolUse` hook to `~/.claude/settings.json` and writes `~/.claude/fleet/pause.sh`, `paused` and `held/` (see Pause all). With Ask me here on, one `PermissionRequest` hook and `~/.claude/fleet/asks/`.
- With a saved account in use, `env.CLAUDE_CODE_OAUTH_TOKEN` in `~/.claude/settings.json`, and `~/.claude/fleet/accounts.json` (see Accounts). Runs `claude auth status` to show the sign-in, `claude auth logout` for Sign out, and `security` for the Keychain on a Mac.
- Runs `ps` (or `tasklist` on Windows), `tail`, `git rev-parse`, `curl` for Slack, `claude -p` over its stream to start a session or send a message to one, `osascript` or `tmux` to type into a terminal session, and `open` for the sign-in window.
- Card summaries and the brief are one small `claude -p` run each: no tools, no MCP servers, a short system prompt, low effort, nothing saved, no title request (about 1,500 tokens instead of about 25,000). What each used is counted under "Fleet itself" in the usage panel.
- Plan usage is asked of Claude Code itself: `claude -p` is started, sent the `get_usage` request that its own `/usage` screen is built on, and closed. No prompt is sent, so nothing is spent and nothing is saved, and the app never sees your sign-in. It is read every 3 minutes while a session is working, otherwise every 10.
- Writing the brief runs `claude -p` once, which sends the recent part of each conversation to Claude through your Claude Code account.

## Tested

On Linux, against real session files with running processes: the session list, states, quiet warning, branch, where each session runs, the full conversation, the doctor, and saving the daily update time. A session whose process had ended was left out.

Not yet run on a real Mac or Windows machine, and not yet tried with a signed-in Claude Code: starting a session, the Slack calls, the brief written by Claude, and the reply to a sent message. Sending was checked as far as the message landing in the session's transcript, and the permission prompt against a stand-in that speaks Claude Code's stream, not against Claude Code deciding to ask. Typing into a terminal was checked with tmux; the Terminal and iTerm route on a Mac has not been run at all.

## Checks

`npm test` (in `app/`) runs `test/run.mjs`: the page with its sample data in Chrome, then, on Mac and Linux, the
real app against a made-up home folder and a stand-in `claude` (`test/stand-in-claude.js`). It never touches the
real `~/.claude` and needs no signed-in Claude Code. On Linux run it under `xvfb-run`. The same checks run on
GitHub for every push, on Mac, Linux and Windows, before the installers are built.

To release a change safely: push it with the version number unchanged, wait for the checks, then push the
version bump. The Update button only appears for a higher version, so nobody is offered a build that failed.
