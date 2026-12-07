# Claude Fleet, the desktop app

One window that shows every Claude Code session open on this computer: a summary that moves from session to session, one dot per session, a card for each, and a bar to write to the one you pick. It reads the same files the Fleet plugin reads, so nothing has to be set up twice.

The whole app is `index.html` in this folder. It is published as a Claude artifact and installed from the Claude desktop app with **Install as app** (Mac and Windows). Opened anywhere else, such as a browser, it shows five sample sessions so the layout can be judged without installing.

## What it does

| Plugin feature | In the app |
| --- | --- |
| Live count and list of sessions, with where each runs | Yes |
| Start a session (`/fleet new`) | Yes, under New session |
| Brief (`/fleet brief`) | Yes, under Brief; one button posts it to Slack |
| Slack alerts: set, test, turn off | Yes, under Slack and alerts |
| Daily update: time, zone, team channel | Yes, as settings; the plugin does the sending |
| Quiet warning after 20 minutes | Yes, on the card |
| Toast when a session finishes or needs you | Yes, as desktop notifications |
| Doctor (`/fleet doctor`) | Yes, under Doctor |
| Full conversation of one session | Yes, expand a card (the plugin has no equivalent) |
| Answer a session, `/fleet tell`, `/fleet all` | Not yet |
| Check-ins (`/fleet status`) | Not yet |
| Send the daily update now | Not yet |

The three "not yet" rows about messages wait on one thing: only the plugin can deliver a message into a running session, so the plugin needs a way to pick up messages the app writes.

## Dot colours

- Flashing blue: working
- Steady green: done
- Steady amber with a ring: needs your input
- Grey: state unknown

## What it reads and writes

- Reads `~/.claude/sessions/*.json` and the tail of each transcript under `~/.claude/projects/`.
- Reads and writes `~/.claude/fleet/slack-webhook`, `team-webhook` and `daily.json`, the plugin's own settings files.
- Runs `ps` (or `tasklist` on Windows), `tail`, `git rev-parse`, `curl` for Slack, and `claude --bg` to start a session.
- Writing the brief sends the recent part of each conversation to Claude through the signed-in claude.ai account.

The app asks once for file access when installed. Without it, it shows nothing from this computer.

## Changing it

Edit `index.html` and publish it again to the same artifact. There is no build step and no dependency.

Not yet tested on a real machine: reading live sessions, starting a session, the Slack calls, and everything on Windows.
