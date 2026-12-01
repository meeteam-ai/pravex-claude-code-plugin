# pravex

Claude Code plugin that reports each finished session to your [Pravex](https://github.com/meeteam-ai) workspace: model mix, tokens, cost, duration, files touched, tests added, tool-error rate and PR link. It reports [OpenAI Codex CLI](https://github.com/openai/codex) sessions from the same machine too — see [Codex CLI](#codex-cli).

## Install

```bash
/plugin marketplace add meeteam-ai/pravex-claude-code-plugin
/plugin install pravex@pravex
```

## Sign in

```
/pravex:login
```

It prints a short code and opens your browser. Approve the code on a page you
are already signed in to, and the plugin collects its credentials itself.

**Nothing is copied and nothing is pasted.** This is the OAuth 2.0 Device
Authorization Grant (RFC 8628), the flow `gh auth login` and `docker login` use,
and it matters here more than most places: a pasted key lands in the clipboard,
in terminal scrollback, and in the session transcript **this plugin uploads**.
One real key was burned exactly that way.

`--api-url` points it elsewhere (`/pravex:login --api-url http://localhost:3000`).
`/pravex:status` says whether this machine is connected and whether you hold a
seat. `/pravex:logout` disconnects it: the server revokes this machine's access
and the credentials are removed. The **Install** page disconnects a machine
remotely. Each login is its own connection, so one machine can be cut off without
touching the others.

### How the sign-in is kept alive

Pravex is its own OAuth 2.1 authorization server. The login returns a short-lived
**access token** (15 minutes, sent as `Authorization: Bearer`) and a **refresh
token** (30 days of non-use, rotated on every use). Both live in
`~/.pravex/config.json` (mode 600):

```json
{ "version": 2, "apiHost": "https://pravex.tenox.ai", "clientId": "pravex-claude-code",
  "accessToken": "…", "refreshToken": "…", "expiresAt": 1762100000000 }
```

The hooks renew the access token a minute before it lapses. A refresh token works
once: the server replaces it on every refresh, and **presenting a used one revokes
the whole connection**. Hooks of several sessions overlap, so a refresh takes the
lock file `~/.pravex/auth.lock`, re-reads the config in case another hook already
renewed, and writes the new pair atomically before anything uses it. A lock left by
a killed hook is broken after 30 seconds. An unreachable server costs nothing: the
credentials stay and the next hook tries again.

If the connection was revoked (from the Install page, by a workspace admin, or by
30 idle days) the plugin removes the credentials and says so: the next prompt after
a `Stop` shows *Pravex: this machine was disconnected… Run /pravex:login to connect
again*, and so does the next session start. A final report that could not be sent
is kept in the spool and goes out after you log in.

**Upgrading from a version with `pvx_` keys:** the old key no longer exists on the
server. The first run drops it from `~/.pravex/config.json` and asks you to run
`/pravex:login` once more. `PRAVEX_API_KEY` is no longer read.

## Know when Pravex is watching

Every new or resumed session opens with one line saying which of four states it
is in: **recording**, **incognito**, **not tracked — no seat** (see [Seats](#seats)),
or **not connected — run `/pravex:login`**.

For an indicator that stays on screen, add it to the status line:

```
/pravex:statusline              # ● Pravex · ◌ Pravex incognito · ⚠ Pravex: no seat · ⚠ Pravex: /pravex:login
/pravex:statusline --uninstall
```

A plugin cannot declare Claude Code's status line (plugin `settings.json` supports
only `agent` and `subagentStatusLine`), so this writes `statusLine` in
`~/.claude/settings.json`. **An existing status line is kept**: it still runs
first and Pravex is appended to its last line. The script is copied to
`~/.pravex/statusline.js`, because the plugin's own directory changes on every
update, and each session start refreshes the copy. Under a managed
`allowManagedHooksOnly` policy only a managed status line shows.

## Seats

A workspace pays per seat, and only members holding one are tracked. Without a
seat nothing is blocked or slowed down, and nothing is sent. The session opens
with the server's own line instead of "recording":

```
Pravex: you don't have a seat in Northwind, so this session isn't tracked. Ask a workspace admin to assign you one.
```

A paused seat has its own line, and the status line shows `⚠ Pravex: no seat`.
When an admin assigns or removes a seat while a session runs, the next reply says
so, once: *you now have a seat in Northwind. This session is tracked from here
on.* or *your seat in Northwind was removed, so the rest of this session isn't
tracked.* Codex shows the same lines as warnings. `/pravex:status` adds a `Seat:`
line.

The answer is cached in `~/.pravex/seat.json`. Session start refreshes it,
waiting 1.5 s at most before falling back to the cache, and so does every
report. While the cache says there is no seat the hooks send nothing, and they
ask the server again after five minutes. Any error sends as before, because the
server checks the seat on ingest anyway. That is also why an older plugin simply
stops being tracked, without saying so. A server from before seats tracks
everyone. A session that ran without a seat is never sent later, even after a
seat arrives.

## Incognito sessions

```
/pravex:incognito
```

The session still appears in Pravex, labelled incognito, with its **token usage,
cost, model and duration**, plus the machine's time zone. The conversation, title,
repository and branch, files touched, pull request and session facets are not
sent, and the command reports straight away so the server scrubs what earlier
progress reports already sent. It lasts until the
session ends and cannot be undone for that session.

Markers live in `~/.pravex/incognito/<session id>` and are pruned after 30 days.

## Codex CLI

The same reporter reads Codex's rollouts (`~/.codex/sessions/`) and reports them
with `agent: codex`, priced at OpenAI's list prices server-side. Codex has no
plugin marketplace, so its hooks are entries in `~/.codex/hooks.json`:

```
/pravex:codex --install      # SessionStart, Stop and SessionEnd hooks
/pravex:codex --status
/pravex:codex --uninstall
```

`--install` copies the scripts to `~/.pravex/codex/` (the plugin's own directory
changes on every update). Every `SessionStart` of either agent compares that
copy's version with the running plugin's and recopies on a mismatch, so updating
this plugin updates the Codex hooks. Existing entries in
`hooks.json` are kept; ours are the ones pointing into `~/.pravex/codex/`.

Codex caps a `SessionEnd` hook at **three seconds**, not enough to parse a
rollout and POST it, so that hook hands the report to a detached child and
returns at once. Like Claude Code, `SessionEnd` does not fire when the terminal
is closed; the `SessionStart` sweep covers `~/.codex/sessions` as well.

Token semantics differ and are settled once, in `scripts/codex-rollout.js`:
OpenAI's `cached_input_tokens` is a subset of `input_tokens` (so billable input
is the difference), `reasoning_output_tokens` is already inside `output_tokens`,
and there is no cache-write charge. Usage comes from the per-response
`token_usage_record` lines, deduped on `response_id` and attributed to the
turn's model; rollouts from CLIs before those existed fall back to the last
cumulative `token_count`.

A machine without Claude Code installs the same hooks with
[`npx @pravex/codex install`](../../packages/pravex-codex/README.md).

## Keep it up to date

Claude Code does not auto-update third-party marketplaces by default, so an
install stays on the version it started with. The plugin checks for a newer version in
the background at session start (at most twice a day, never blocking startup) and
says so in the start message and as `⬆ /pravex:update` on the status line. It never
updates itself. Run `/pravex:update` (it refreshes the
marketplace, updates, and tells you to `/reload-plugins`), or turn auto-update on
under `/plugin` → Marketplaces → pravex.
Organizations rolling it out through managed settings set `"autoUpdate": true`.

## How it works

The plugin reports at three points in a session's life:

| Hook | What it does |
| --- | --- |
| `SessionStart` | Reports the session as **live**, sweeps for any earlier session that was never reported at all, and sends the [setup snapshot](#the-setup-snapshot) when it changed |
| `Stop` | Updates the running numbers after each assistant turn |
| `SessionEnd` | The final report, with the transcript |

⚠️ **`SessionEnd` does not always fire.** It fires on `clear`, `logout`,
`prompt_input_exit` and `other` — closing the terminal or killing the process
fires **nothing**, and that session would never be reported at all. That is
measured, not assumed, and the spool does not help: it replays POSTs that
*failed*, not hooks that never *ran*. The `SessionStart` sweep is the fix, and
ingest is idempotent on the session id, so re-reporting costs nothing.

The sweep is bounded to recent transcripts by both count and age: the projects
directory grows without limit, and a hook that read two years of history on every
session start would be worse than the problem it solves.

The transcript is sent **only on the final report**. A `Stop` hook fires after
every assistant turn, and re-uploading tens of kilobytes each time would be pure
waste — the server summarises once, when the transcript arrives.

- `scripts/report-session.js` serves all three, for both agents (`--agent codex` or, failing that, whatever the first line of the transcript says).
- The script parses the session transcript (`transcript_path`), aggregates usage per model (deduped by message id, `<synthetic>` error turns excluded), and grabs any PR URL.

**Duration is active time, not wall clock.** Gaps longer than five minutes are dropped, because the first and last transcript timestamps count a laptop left open overnight as work — one real session measured 7,237 wall-clock minutes against ~110 minutes of activity.

**`filesTouched` undercounts on purpose.** An `Edit`/`Write`/`MultiEdit`/`NotebookEdit` call counts only once its `tool_result` confirms it landed, so a denied or failed edit is not a touched file. Files written through `Bash` are picked up for the shapes a command line can be read from — redirections, `tee`, `sed -i`, `cp`/`mv` — but a script that opens its own files (common under `--dangerously-skip-permissions`) is invisible from here. Undercounting is the deliberate trade: inventing a file that was never written would be worse.

**A report that cannot be delivered is spooled, not lost.** Failures from the network or a 5xx are parked under `~/.pravex/spool/` (at most 50, oldest dropped) and replayed at the start of the next session. Ingest is idempotent on `externalId`, so a replay is safe. A 4xx is our own bad request and is never retried.

**Titles are redacted.** When a session has no `ai-title`, the title falls back to the first user prompt — which is routinely a pasted credential. Key-shaped tokens are masked before the payload leaves the machine.
- It `POST`s to `/api/sessions` with the OAuth access token as a Bearer. Cost is computed **server-side** from list prices.
- Idempotent: re-posting the same `session_id` updates the row.
- Never blocks Claude Code — errors go to `~/.pravex/last-report.log`. Check with `/pravex:status`.

### Coding sessions only, never chat

The plugin reports **coding sessions** from Claude Code and Codex. It never reports a
Pravex chat. Chats in Pravex are recorded by Pravex itself, so if the plugin reported
them too, the same work would count twice.

- **What it reads:** only Claude Code transcripts (`~/.claude/projects`) and Codex
  rollouts (`~/.codex/sessions`). A chat in Pravex never touches this machine's
  transcripts.
- **What it sends:** the `agent` is always `claude-code` or `codex`, even if
  `--agent` names something else, and a report never carries a `kind`. The server
  files every report from the plugin as a coding session.
- **Where it sends it:** only `POST /api/sessions`, the seat check
  (`GET /api/me/seat`) and, at session start, the setup snapshot
  (`PUT /api/claude-setup/snapshot`, see [below](#the-setup-snapshot)), which
  carries no conversation at all. It calls no chat route.
- **The server enforces it as well:**
  - it refuses a `pravex-chat` agent with `400`;
  - it drops a `kind` sent in the body;
  - it answers `409` to a report whose id belongs to a chat. A `4xx` is never
    retried, so such a report is dropped, not spooled.

`/pravex:status` and the status line describe this machine's coding sessions: the
connection, your seat, and whether the current session is recorded. Your seat
concerns coding sessions only, and chatting in Pravex never depends on this plugin.
`scripts/chat-boundary.test.js` pins all of this.

## What it sends about the conversation

The session report carries an **extracted** transcript, not the file on disk.

Measured across 358 real transcripts (1.4 GB), `attachment` lines are **79.9%**
of the bytes — `hook_success` alone is 64% of a file — and most of what is left
under `user` is tool *output* rather than anything a person typed. Keeping only
user prompts, assistant prose and the tool **names** comes to 0.076% of raw:

```
51.7 MB raw  ->  847 turns  ->  39 KB gzipped  ->  51 KB on the wire
```

That ratio is why this is cheap enough to do at all, and it is also what keeps
attachments and hook output — the two things most likely to carry somebody's
environment — from ever leaving the machine.

- **Tool names, never arguments or results.** "It ran `Edit` and `Bash`" is what
  a summary needs. A `Bash` command line or a `Read` result is exactly the sort
  of thing that carries a path, a hostname or a token.
- **Redacted before it is cut.** Key-shaped tokens are masked first, then long
  messages are truncated — the other order can leave the front half of a key in
  place, and half a token is still most of a token.
- **Capped at 1 MB gzipped**, about twenty times the worst case measured. Past
  that, turns are dropped from the **front**: the end of a session is what a
  summary is about; the opening of a long one is setup.
- If it cannot be packed at all it is simply **absent**, and the metrics still
  report.

## Payload

```json
{
  "externalId": "<claude session_id>",
  "title": "...", "repo": "owner/name", "branch": "main",
  "startedAt": "ISO", "endedAt": "ISO",
  "usage": [{ "model": "claude-opus-5", "inputTokens": 0, "outputTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0 }],
  "filesTouched": 0, "testsAdded": 0, "retryRate": 0, "prUrl": "https://github.com/.../pull/1",
  "tz": "America/Bogota",
  "facets": {
    "v": 2,
    "languages": { "TypeScript": 12, "Python": 3 },
    "fileKinds": { "test": 4, "docs": 1, "config": 2 },
    "tools": { "edit": 30, "shell": 12, "read": 40, "search": 9, "mcp": 5 },
    "toolUses": 96, "toolErrors": 4, "linesAdded": 420, "linesRemoved": 130,
    "commits": 2, "prsOpened": 1, "testRuns": { "passed": 5, "failed": 2 },
    "commands": { "model": 2, "compact": 1 }, "skills": { "code-review": 1 },
    "subagents": { "Explore": 3 }, "mcpServers": { "linear": 5 },
    "prompts": 14, "interrupts": 1, "permissionDenials": 0, "compactions": 1, "apiErrors": 0,
    "permissionMode": "default", "surface": "cli", "effort": "high"
  },
  "transcript": { "encoding": "gzip+base64", "format": 1, "turns": 847, "dropped": 0, "data": "H4sIA..." }
}
```

`facets` is counts, categories and the names of commands, skills, subagent types
and MCP servers — no path, file name, command line or argument leaves the machine.
It is computed in the same pass over the transcript (and its subagents'), and simply
absent if it could not be computed. An incognito report carries `usage`, timing and `tz`, and
never `facets`. The full field list is in the [root README](../../README.md#what-it-sends).

## Agent flows on this machine (0.14.0)

Since 0.14.0 the setup snapshot (below) also carries what an agent flow needs to know
before it runs here, and the plugin can run flows for you:

| Part | What is sent |
| --- | --- |
| Folders | The folders Claude Code was opened in (from `~/.claude.json`), `permissions.additionalDirectories`, and the folders Claude Desktop's filesystem server may read; your home directory is written `~`; each with the repository (`owner/name`) it holds |
| Check commands (0.16.0) | For each of those folders with a `package.json`: the package manager, the **names** of its scripts (never their bodies, at most 60) and up to four commands worth checking with (lint, types, test, build). Read from `package.json` files, lock file names, `turbo.json` and the workspace list; nothing is run |
| Connections | GitHub, GitLab, AWS, Google Cloud, Azure, Kubernetes, Docker, Vercel, Supabase, npm: whether each is connected, configured or only installed, read from the tools' own config files. Only names come out (gh's account name, registry hosts, profile and context counts); **no token is ever read into the snapshot** |
| Capabilities | Whether your permission rules allow, ask or deny `edit`, `write`, `bash`, `git-push`, `gh-pr`, `run-tests` and `web-fetch`. The rules themselves stay here |
| Agent prompts | The body of each agent file, with key-shaped strings masked, at most 6,000 characters each and 250,000 in all |

Every session start also sends a small machine status to `PUT /api/claude-setup/machine-status`:
the plan usage the Pravex status line last saw (Claude Code's 5-hour and 7-day
`used_percentage`, kept in `~/.pravex/plan-usage.json`), the flow runner's state and
whether Claude Code is signed in and until when (`claude auth status --json`, 0.16.0;
**never the account, e-mail or organisation**).

**The flow runner** is opt-in: `/pravex:flows install` schedules `flow-runner.js --tick`
every minute (launchd, cron or Task Scheduler). It runs only the flows **you**
assigned to this machine in Pravex, with your Claude Code, each live run in its own
git worktree on a new branch, and respects each flow's plan limits (start only below
a percentage, stop above another). `/pravex:flow-test <flow>` tests a flow here
without changing anything: agents run in plan mode and say whether they could do
their task. `/pravex:flows uninstall` removes the schedule.

In a live run (0.15.1): while a check is failing nothing leaves the machine (no pull
request, deploy or approval); each agent's report is handed to the next one; an agent
that edits may run the flow's own check commands, exactly as written; and work that
did not reach a pull request is committed to the run's local branch, never pushed.
A run ends early, saying so, when Claude Code is signed out on the machine
(`claude auth login`).

A flow with plan limits asks Claude where the plan stands before it runs (0.15.2): one
word to the smallest model, with no tools, hooks or saved session, so no terminal has
to be open. The scheduled check asks too, at most once an hour, when nothing has read
the plan lately.

Since 0.16.0 flows are safer, sooner and visible:

- **An agent may do what its flow lists, in its own copy of the repository.** Only the
  listed tools exist for it (an empty list is a reader's: Read, Grep, Glob), every use no
  rule allows is denied without asking, reading, searching and writing files is scoped to
  the run's copy, and no MCP server is there unless the flow lists its tools. A test only
  reads. Changing `.git`, `.claude`, `.mcp.json` or `.husky` is refused even when the task
  asks for it, because they decide what runs next: such a change is yours to make. A copy
  whose `.git` was replaced anyway fails the run and is left in `~/.pravex/runs`.
  Your own and the repository's Claude Code settings are still read, so that its hooks
  report the session: **an allow rule of yours (`Bash(npm:*)`, for example) also counts
  for the agents that have that tool.** Bash is as wide as its rules: a command it allows
  can reach whatever you can, outside the copy too. Claude Code must be recent enough to
  know these limits; an older one refuses to start the agent.
- **Agents and checks do not push.** Every agent starts with `git push`, `gh pr merge`
  and `gh workflow run` denied, and agents, check commands and the dependency install
  run with a git that has nowhere to push to, so a script an agent edited cannot push
  either. The runner's own push, after the checks, is the only one. It is a strong
  protection, not a sandbox: a command that rewrites its own environment or git options
  can undo it, so give an agent no more tools than its task needs. A check whose own
  tests push to a temporary repository fails under it.
- **It goes on with what is next, and does not repeat.** A live run of a flow that opens
  pull requests reads the flow's own open ones with `gh` (title and changed files) and
  tells its agents what already waits for review. When everything it changed is already
  changed by those, it opens no other: the work stays on the run's local branch and the
  run passes. A schedule stops at the flow's limit of open pull requests (three unless
  you set it; one means "wait for my review"); a run you ask for goes on. When `gh`
  cannot answer, the run goes on without the list.
- **You confirm the first scheduled run** of a flow on your machine, in Pravex.
- **It starts within a minute.** A tick with nothing to do is one small request, and a
  tick during a run is silent. A schedule installed before 0.16.0 moves from every 15
  minutes to every minute at a session start, never during a run, and keeps its PATH.
- **You see it work, and stop it at once.** While an agent works, Pravex is told its
  turns and the *name* of its tool every 15 seconds, when they change. Stopping the run
  in Pravex ends the agent or check and everything it started, and keeps the work on the
  run's local branch.
- **It says why it failed.** When a check or an agent fails a live run, one question to
  the smallest model (no tools, hooks or saved session) reads the end of its output, with
  key-shaped strings masked, and its answer is shown with the run. Not asked when Claude
  Code is signed out or the plan limits say stop; its cost counts in the run's.

Since 0.17.0 a requirement can be built end to end:

- **Say what should be done; Pravex builds it here.** A requirement written in Pravex for
  this machine is picked up by the minute check (or run by hand: `/pravex:build "..."`).
  It first answers whether it can be built and verified here, and stops with an
  alternative when it cannot. Then it writes the acceptance criteria, splits the work into
  parts and, for each part, writes tests that fail first, builds until they pass, runs the
  repository's own checks and has a fresh agent review the change, fixing and diagnosing
  in rounds until the part is done or set aside. The parts are joined and checked together.
- **The code decides, not an agent.** What happens next is chosen by a state machine from
  a journal in `~/.pravex-builds/<id>`; agents are short `claude -p` jobs with a schema for
  their answer. The tests an agent wrote are frozen by hash, a part may only change the
  files its plan lists, and skipped tests or silenced checks are caught.
- **Agents that write run in Claude Code's sandbox**: no network, no reading `~/.pravex`,
  `~/.ssh` or other private folders, no writing outside the build's own clone. Claude Code
  must be able to start its sandbox; otherwise the run pauses and says so.
- **Nothing is pushed until the work is done.** The runner pushes the build's branch and
  opens one pull request when the run is done or partly done; agents and checks cannot
  push. `PRAVEX_WORK_NO_PUSH=1` turns pushing off on a machine.
- **Checks that cannot run stop the run instead of wasting rounds** (0.18.0). A check
  that fails before it tests anything (a variable nobody set, a database it cannot
  reach, "no test files found") is not work for an agent. The run pauses as soon as it
  sees one — while preparing, when the first tests are written, after a build, or when
  the diagnosis says the cause is the machine — keeps what was built on a branch, and
  says what is missing. Set it and resume: the run checks again from the start, takes in
  whatever was merged into the main branch meanwhile, and starts that part over. Resume
  without fixing it and the run goes on without those checks, and its report says so.
- **It prepares by itself what is not a secret** (0.19.0). Before stopping for checks
  that cannot run, the engine (code, not an agent) fills what it can without a secret:
  random text for values only the application reads (`SESSION_SECRET`, salts, signing
  keys), this machine's addresses from the committed `.env.example`, stand-ins that
  let the application start (local storage, a bucket, a test email), and the local
  services the repository's compose file names (a database, a cache, storage) under the
  project name the developer uses. It writes them to the machine's file, runs the check
  again and goes on. Somebody else's keys (Stripe, Apple, Google, AWS, mail…) are never
  made up: those, and only those, stop the run. It never reads the real `.env`; the
  values never go to an agent, the repository or Pravex — only their names and how they
  were made. `cfg.autoPrepare: false` turns it off for a run.
- **Each part proves itself with its own tests** (0.19.1). A plan that gives two parts
  the same test file is refused and asked again, before anything is built, and a part
  never rewrites the tests an earlier part already proved with: those are put back and
  the tester is told to write its own file. When Claude Code refuses an agent a file
  tool, the run says which file. A check that only says it could not reach a local
  service (`ECONNREFUSED`, no variable named) gets the committed example's addresses of
  this machine that are not set yet (`REDIS_URL=redis://localhost:56379`), since the
  application may fall back to a default port the repository does not use; a database
  only when it is a test one, so no check writes to the developer's own data.
- **It never fills the machine's memory** (0.19.2). End-to-end checks start a web
  server, an API and a browser at once. Before each check, and before each agent that
  writes, the engine looks at the memory the system can give (`vm_stat` on macOS,
  `MemAvailable` on Linux, not just free pages) and, when there is less than a check
  needs (3 GB, at most a quarter of the machine; an agent 1.5 GB), it waits, says so
  once (Pravex shows it waiting) and goes on by itself when there is room.
  `PRAVEX_MIN_FREE_GB` on the machine or `cfg.minFreeGb` changes the figure; 0 turns
  it off. Agents that write may no longer start browsers, end-to-end suites, dev or
  production servers, full builds or containers: Claude Code refuses those commands to
  them, and the engine runs the checks itself, one at a time.
- **Wrong tests are mended, not worked around** (0.19.3). When a diagnosis finds a
  part's tests wrong, they are written anew once; found wrong again, the tester mends
  exactly what the diagnosis points at (an ambiguous selector, a wrong expectation),
  keeping every test, and the part is checked again without spending a build round. A
  mend that drops or skips a test is not taken. The builder is told never to change
  the product to fit a test that is wrong.
- **Values reach checks run through Turborepo** (0.19.4). Turborepo in strict mode
  hands a task only the variables its `turbo.json` lists, so the machine's values never
  reached the tests. Checks now run with `TURBO_ENV_MODE=loose` (unless the machine sets
  it). And when every variable a check says is missing is one this machine already
  gives, the run no longer stops to ask for it again: it is an ordinary failing check.
- **What the checks need from the machine** is said in `.pravex/project.json`, a file
  agents cannot change: `{"checks": ["pnpm test"], "setup": ["docker compose up -d db"],
  "env": ["TEST_DATABASE_URL"]}`. The values go in `~/.pravex/env/<owner>__<repo>.env`
  (`NAME=value` lines, written by a person). Only the checks the engine runs get them;
  agents never do, and they never go in the repository or to Pravex. `setup` runs after
  installing, with the same rules as checks plus `docker`/`docker-compose`; it never
  publishes, deploys, logs in or pushes.
- **You decide what matters.** Decisions taken where the requirement said nothing are
  listed in Pravex; objecting to one makes the run replan. A run can be paused, resumed
  with more budget, or cancelled from Pravex, and pauses by itself at its budget or time
  limit. With autonomy 0 it stops after the plan and waits for "Start building".
- **What Pravex receives** is the run's progress: its parts, criteria, the names of their
  tests, check commands and the end of a failing output, decisions, costs and the final
  report. Pravex masks key-shaped strings before storing any of it. Your code stays on
  this machine and in the pull request.

## The setup snapshot

Since 0.13.0, a session start that holds a seat also sends a snapshot of how this
machine's Claude Code is set up, so the workspace can see which MCP servers,
agents, skills, commands, plugins and hooks you have, and suggest improvements.
**Your workspace admins can see it.** It goes to `PUT /api/claude-setup/snapshot`,
in the background (two seconds at most, never delaying the start), and only when
it changed or 24 hours after the last one the server accepted for this machine and
repository (`~/.pravex/setup-sent.json`).

It is **names and shapes, never values**:

| Part | What is sent |
| --- | --- |
| Machine | A random id kept in `~/.pravex/machine-id` (not derived from the hardware), the hostname's first label, platform, architecture, plugin and Claude Code versions |
| MCP servers | Name, transport (`stdio`, `http`, `sse`), scope (`user`, `project`, `local`, `plugin`), the launcher's base name for stdio (`npx`, `uvx`, `docker`) or the URL's **host** for http |
| Agents, skills, commands | Name, the first 160 characters of the frontmatter description, an agent's model and tool names, and where the file sits under its folder (`agents/reviewer.md`) |
| Their text (0.20.0) | The body of each agent file, `SKILL.md` and command file after its frontmatter, with key-shaped strings masked, at most 6,000 characters each (and how long it was when cut) and 250,000 in all; for a skill, the **names** of its other files, never their content |
| Plugins | Installed plugin ids, whether each is enabled, and its version |
| Hooks | Event and how many hooks run on it, per source |
| Permissions | How many allow, ask and deny rules there are, the default mode, the model and effort, whether a deny rule covers `.env` files or secrets, whether the dangerous-mode prompt is skipped, whether a status line is set |
| `CLAUDE.md` | Whether it exists, and how many lines |
| Workflows | How many GitHub workflows the repository has, and how many use `anthropics/claude-code-action` |

It reads `~/.claude/settings*.json`, `~/.claude.json`, `~/.claude/{agents,skills,commands}`,
each enabled plugin's directory, and in the session's repository `CLAUDE.md`,
`.claude/CLAUDE.md`, `.mcp.json`, `.claude/settings*.json`, `.claude/{agents,skills,commands}`
and `.github/workflows/`. **Never sent:** MCP `env`, `headers` or `args`, URL paths
or queries, permission rule strings, hook commands, `CLAUDE.md`, a skill's supporting
files, or the content of any other file. A name that does not look like one (letters,
digits and `.:@/_-`, at most 64 characters) is dropped, and every list stops at 100.
A broken file is skipped.

**Agents, skills and commands open in the X-ray with their full text** (0.20.0). You see
your own; your workspace's admins see yours. Two ways to keep text here:

- **Private items.** List them in `~/.pravex/config.json` (the file your sign-in lives in;
  signing in again or a token refresh keeps the list):
  `"private": ["ops:deploy", "reviewer", "/review-pr", "gsd:*"]`. A name is written as
  Claude Code calls it (`plugin:name` for a plugin's), and a trailing `*` takes every name
  that starts so. A private item travels as its name and where it comes from, so its uses
  still count: no description, no text, no file names.
- **The workspace's switch.** An admin can turn item text off in Settings › Workspace.
  The server then stores none (it drops whatever arrives) and says so in its answer; the
  plugin keeps that in `~/.pravex/setup-policy.json` and stops reading any prompt, body or
  file name until the server says it is back on.

A machine on an older plugin keeps sending what it sent before; the X-ray asks it to run
`/pravex:update`.

Nothing is sent for an incognito session or without a seat, and nothing reads
your setup for Codex. Set `PRAVEX_SETUP=0` to turn it off on this machine.
`scripts/setup-snapshot.test.js` builds a fixture full of fake keys and asserts
that none of them reaches the snapshot.
