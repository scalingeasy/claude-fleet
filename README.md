# SME Fleet

One master view of every Claude Code session running on your machine.

Fleet finds your other sessions by itself: start Claude Code in another project and it appears. It only sees sessions on your own machine and account, never anyone else's.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install fleet --marketplace scalingeasy/claude-fleet
```

Answer `y` to add the marketplace, then press Enter to install for your user. Fleet is active straight away and in every session you start after.

From a shell instead:

```
claude plugin install fleet --marketplace scalingeasy/claude-fleet
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `scalingeasy/claude-fleet`, then Add plugin.

The repository is private. Your machine needs GitHub access to it already set up (`gh auth login`, then `gh auth setup-git`, or an SSH key): the install never asks for a password.

Needs Claude Code 2.1.224 or newer (`claude --version`).

## What you get

- **A band above the prompt** with a live count of your other sessions: how many need you, are working, or are ready.
- **A pane** (`/fleet`) listing every other session, grouped by state. A session that stopped to ask you something is listed under Needs you, with its question. Each row shows the project, how long it has been in that state, and what it is working on.
- **Start a session from here**: press `n` in the pane, or run `/fleet new <project> <what to do>`, and a new session starts on that task in the background and shows up in the pane.
- **Answer from here**: press the number of a session under Needs you, type your answer, and press Enter. It is sent to that session without leaving this terminal. When the session has answered, its reply is written into this terminal as a dim line starting `Fleet ·`, so you do not have to switch to read it. The same goes for `/fleet tell` and `/fleet all`.
- **A quiet warning**: a session that has been working for 20 minutes with nothing new written is marked `quiet`, with a toast and a Slack alert, since it may be stuck.
- **Check-ins**: in the pane, press the number of any other session to ask it for a short status update, or `a` to ask all of them. Each reply arrives in the session you asked from.
- **A one-click brief**: press `b` in the pane, or run `/fleet brief`, for a plain-English summary of every session: what it is about, where it stands, and what is waiting on you. It is written from each session's transcript, so no session is interrupted.
- **A daily update in Slack**: once a day at the time you set, what got done in the last 24 hours, project by project, as a numbered list you can read out in a meeting.
- **A toast** when a session finishes or needs you.
- **Slack alerts** (optional) for the same two moments, so you hear about them away from the terminal.

## Commands

| Command | What it does |
| --- | --- |
| `/fleet` | Opens the pane |
| `/fleet new <project> <task>` | Starts a new background session on the task. The project is one with a session running, a folder in your home folder, or a full path |
| `/fleet brief` | Writes a short plain-English brief of every other session |
| `/fleet daily 19:00` | Sends the daily update to Slack every day at that time (your computer's time zone; add one, such as `Africa/Cairo`, to set another) |
| `/fleet daily now` / `/fleet daily off` / `/fleet daily` | Sends it now / turns it off / shows the setting |
| `/fleet daily team <webhook address>` / `/fleet daily team off` | Also posts your daily update to a team channel, under your name / stops that |
| `/fleet status` | Asks every other session for a status update |
| `/fleet tell <session> <message>` | Sends a message to one session (a name prefix is enough) |
| `/fleet all <message>` | Sends a message to every other session |
| `/fleet slack <webhook address>` | Turns on Slack alerts and sends a test message |
| `/fleet slack test` / `/fleet slack off` | Sends a test alert / turns alerts off |

## Slack alerts

Create an incoming webhook in Slack (api.slack.com/apps, Create New App, Incoming Webhooks, Add New Webhook, pick yourself or a private channel) and run `/fleet slack <webhook address>` once.

Fleet then posts there when a session finishes or stops on a question after at least two minutes of work, and always when it opens a question dialog or permission prompt. Each message carries the project name, the session's title and the last line it said. The address is kept in `~/.claude/fleet/slack-webhook` on your machine. Alerts only go out while your computer is awake and a session is running.

## Daily update

Set up Slack alerts first, then run `/fleet daily 19:00`. Each day at that time Fleet reads the last 24 hours of every session, open or closed since, and posts one message to your Slack webhook: for each project, a numbered list of what got done and one line on what is next.

It needs a Claude Code session open and your computer awake. If neither is true at the set time, it goes out the first moment after it that one is, until midnight. The setting is kept in `~/.claude/fleet/daily.json`.

To share it, create an incoming webhook for the team's channel and run `/fleet daily team <webhook address>`. Your update then also goes there each day, headed with your name, so everyone's updates sit in one place.

## Starting a session

`/fleet new my-app fix the invite email` starts a session in the my-app folder with that task. It runs in the background with your usual settings; open it in a terminal with `claude attach <id>` (Fleet prints the id). It only works in a folder where you have opened Claude Code before and accepted the trust prompt.

## Notes

- Fleet reads the session files Claude Code keeps under `~/.claude` and the tail of each session's transcript. With Slack alerts off, nothing leaves your machine. With them on, only the alert text described above goes to your own Slack webhook.
- The brief and the daily update each send the recent part of each session's conversation to Claude through your own Claude Code account, as one extra model call that counts toward your usage. The daily update's text then goes to your Slack webhook.
- A message cannot approve a permission prompt in another session: you still answer those in that session's own terminal.
