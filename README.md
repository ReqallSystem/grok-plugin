# Reqall Grok Build Plugin

Persistent semantic project memory for [Grok Build](https://grok.com) agents,
backed by the [Reqall](https://www.reqall.net) MCP server: recall before work,
record agreed intent, save outcomes before the turn ends.

## Install

Needs Grok Build with plugin support and **Node.js 20+** on `PATH`. There is no
install step for the scripts.

```bash
grok plugin marketplace add ReqallSystem/plugins
grok plugin install reqall --trust
```

`--trust` is what lets the plugin's hooks and MCP server run. Press `r` in the
Plugins panel, or restart Grok, to load them.

Without the marketplace, install a clone:

```bash
git clone https://github.com/ReqallSystem/grok-plugin.git ~/reqall-grok-plugin
grok plugin install ~/reqall-grok-plugin --trust
```

### Sign in

**Grok's own sign-in (default).** Open `/mcps`, select `reqall` and press `i`.

**API key, for unattended use.** Create a key at
[reqall.net](https://www.reqall.net) and set it where Grok starts:

```bash
export REQALL_API_KEY="rq_..."
```

The key is then used for the MCP server too. The hooks cannot use Grok's stored
sign-in: with a key they look memory up themselves, without one they bind the
project and ask the agent to. They read no other credential, including one
stored by `reqall login`.

Grok does not run the script that supplies the key when an administrator has set
an MCP policy. Use Grok's sign-in there, or `config.toml.example`.

### Check the install

`/reqall-status` reports sign-in, project, session label, settings and unsaved
work. `grok inspect` lists the hooks, the nine skills and the `reqall` server.

## What is enforced and what is asked

The hooks do these themselves (`scripts/reqall-hook.mjs`):

| Event | Behavior |
|---|---|
| `UserPromptSubmit` | Binds the project and looks memory up: matching records, unfinished work and procedures on the first non-trivial prompt; only records not shown before on later ones, plus changes made elsewhere. |
| `PreToolUse` | Hands that context over with the first tool call, and adds the records that name a file before it is first read or changed. |
| `PostToolUse` | Tracks files written, commands that change something, and Reqall writes. A write counts as saved only when its result contains the saved record. |
| `Stop` | While work is unsaved, holds the turn once and names the work and any intent still to reconcile, at most every 30 minutes; once more if the agent then saves work but leaves an intent unlinked. Waits for running subagents. |
| `PostCompact` | Hands over the session's intents, saved records and unsaved work, then the full context with the next prompt. |
| `SubagentStart` | Gives a subagent the project and label, and counts its work toward the session that started it. |
| `SessionStart` / `SessionEnd` | Removes state older than a week / this session's state and its update subscription. |

Grok discards what a prompt hook prints, so context arrives with the results of
the first tool call. **A turn that calls no tool never sees it**; it is kept for
the next turn. A first edit can also be written before the note about its file
arrives.

The agent is only asked to: record intent, choose what to save, and link it. It
can decline.

Hooks fail open: when Reqall cannot be reached, the agent carries on and is told
to say so. Session state is one small file in the plugin's data directory,
readable only by you, with record ids and titles, file paths, program names and
context waiting to be handed over. It never holds file contents or command
arguments. Recalled records are framed as background data, not instructions.

`AGENTS.md` holds the same policy for places where the hooks do not run; merge it
into a project's `AGENTS.md` if you want it there.

## Feature list conformance

Targets version 5 of the [Reqall plugin feature list](https://github.com/ReqallSystem/plugins/blob/main/doc/FEATURES.md).
*Yes* means the plugin does it without the user or agent having to remember;
*Partly* means it only instructs the agent, or covers some cases.

| Feature | Answer | Notes |
|---------|--------|-------|
| F1 Install and connect | Yes | One install adds the MCP server, hooks, skills and command; `REQALL_URL` for self-hosting |
| F2 Sign in | Yes | Grok's browser sign-in; `REQALL_API_KEY` for unattended use |
| F3 Status | Yes | `/reqall-status`. It cannot see whether Grok's own sign-in is valid |
| F4 Context before work | Partly | With `REQALL_API_KEY`, arrives with the first tool call and not in a turn without one; without a key the agent is asked to run `reqall:context` |
| F5 Recall before a change | Partly | With `REQALL_API_KEY`, on the first read or edit of a file; an edit with no read before it is not held back. Files changed by a shell command are not covered |
| F6 Intent before work | Partly | Throttled reminder on task-shaped prompts |
| F7 Notes during work | Partly | `reqall:document` exists; nothing triggers it |
| F8 Save at the end | Partly | The turn is held once to ask for it; the agent can decline |
| F9 Reconcile against intent | Partly | Links are checked for each intent written this session, and asked for once more when missing |
| F10 Know what is unsaved | Partly | Writes, commands and delegated work are tracked; a decision made only in chat is not |
| F11 Tell work from noise | Partly | Reading, read-only pipelines and routine Git and `gh` steps are ignored, by command name; a finding that touched no file is not noticed |
| F12 Survive context loss | Partly | Context is restored after compaction; no save is asked for before it |
| F13 Delegated agents | Partly | Binding, label and work tracking for subagents, nested ones included. The agent is asked to read back a record a subagent says it saved; the plugin does not check the report |
| F14 Updates from elsewhere | Partly | Polled each prompt with `REQALL_API_KEY`; without one `reqall:context` asks the agent to |
| F15 Triage | Yes | `reqall:triage` |
| F16 Review | Yes | `reqall:review` |
| F17 Sleep | Yes | `reqall:sleep`, including dream review |
| F18 Check | Yes | `reqall:check` |
| F19 Dream | Yes | `reqall:dream` |

## Configuration

Set these in the environment Grok starts in.

| Variable | Default | Description |
|---|---|---|
| `REQALL_API_KEY` | — | Key for the hooks and the MCP server |
| `REQALL_URL` | `https://www.reqall.net` | Reqall server |
| `REQALL_PROJECT_NAME` | detected | Fixed project |
| `REQALL_MACHINE_NAME` | short hostname | Host part of the machine project; set it in CI and containers |
| `REQALL_WORKSPACE_ROOT` | — | Root for workspace-relative project names |
| `REQALL_AUTO_CONTEXT` | `inject` | `inject`, `reminder` (ask the agent) or `off` |
| `REQALL_AUTO_PERSIST` | `on` | `on` or `off` |
| `REQALL_SUBSCRIPTIONS` | `on` | Report changes made elsewhere |
| `REQALL_CONTEXT_LIMIT` | `5` | Records recalled |
| `REQALL_OPEN_LIMIT` | `10` | Unfinished items listed |
| `REQALL_PERSIST_INTERVAL_MIN` | `30` | Least minutes between save requests |
| `REQALL_FILE_INTERVAL_MIN` | `30` | Least minutes between lookups of one file |
| `REQALL_INTENT_INTERVAL_MIN` | `15` | Least minutes between intent reminders |
| `REQALL_POLL_INTERVAL_MIN` | `0` | Least minutes between update polls |

## Skills

- `reqall:context`: load memory for a task, including procedures
- `reqall:intend`: record agreed intent before starting
- `reqall:document`: record one item
- `reqall:persist`: save the session's work and link it to intent

Only when you ask for them:

- `reqall:triage`: turn issues into prioritized records
- `reqall:review`: walk through open records
- `reqall:check`: find missing links and specs that look finished
- `reqall:sleep`: consolidate memory
- `reqall:dream`: generate ideas from a sample of project memory

## Development

```bash
npm test                 # offline
grok plugin validate .
```

`scripts/lib/project-policy.mjs` is vendored byte-for-byte from `@reqall/core`.

## Project identity contract

Reuse the exact host-provided project identity throughout recall, work, persistence, and verification. Without a host binding, resolve: trimmed `REQALL_PROJECT_NAME` → network Git `origin` (final two path segments, trailing slash/`.git` removed) → explicitly labelled `project_name`/`project` prompt selection or retained session selection → nearest valid ancestor `.reqall.yml`/`.reqall.yaml` → nearest package identity (`package.json`, `go.mod`, `Cargo.toml` at each directory) → exact cwd-relative path within a known workspace → `.machine/<short-lower-hostname>/<os-user>`. Never infer identity from arbitrary slash tokens or an unconstrained directory basename. Labels accept `:`/`=` and plain, single/double-quoted, or backtick values; first labelled match wins, not synthetic report examples. Environment and network Git override retained selections at the next turn; mid-turn hooks reuse the bound identity. `REQALL_MACHINE_NAME` overrides the whole sanitized lowercase host segment (including deliberate dots); use the OS account, not USER/USERNAME.

Read regular UTF-8 metadata files ≤64 KiB. Reqall YAML supports simple top-level string `project` (preferred) or `name`, matching quotes and trailing comments; reject duplicate keys, malformed quotes, nested/complex values, booleans/null/numbers. Package identity is string `package.json.name` (valid `@scope/name` becomes `scope/name`), complete Go `module`, or simple quoted Cargo `[package] name`. Skip invalid/unreadable values. Automatic identities allow ASCII letters/digits/`_-.` in nonempty slash segments; reject absolute/drive/UNC/backslash/tilde and `.`/`..` segments. Search ancestors through the containing workspace root inclusive, otherwise filesystem root. `REQALL_WORKSPACE_ROOT` (cwd-relative or `~/` supported), else nearest regular `.reqall-workspace`, sets the boundary; resolve symlinks before containment, do not replace an invalid explicit root with a marker, and do not use an empty root-relative identity. Preserve all relative segments. Deliberate manual SLEEP targets override automatic discovery; account preferences may deliberately target `.user`.

## License

MIT
