# Agent Guidelines — wowdeck

Binding for every coding agent and human working on this repository.

## Project policy

1. **`wowup/` is read-only**: a pinned WowUp reference checkout. It is not
   tracked (`.gitignore`); `make wowup` recreates it at the pinned commit when
   missing. Code adapted from it lives in project-owned modules under
   `backend/src/wow/`, carries a header naming the upstream path and commit,
   and gets an entry in `docs/wowup-provenance.md`. The plugin never imports
   from `wowup/`.
2. **Engine runs on Bun alone**: no `electron`, no Node-only APIs Bun cannot
   polyfill, no WowUp Electron services.
3. **Frontend (`src/`) is browser-only**: it talks to the engine through the
   engine link's typed `rpc` (`src/engineLink.ts`) and never touches paths or
   Node APIs.
   All filesystem work is backend-side.
4. **Contracts first**: every API change starts in
   `backend/src/api/contracts.ts`. An engine method goes in `MethodMap`;
   `main.py` forwards it unchanged, so it needs only the contract entry and
   its engine handler. A method `main.py` answers itself goes in
   `BridgeMethodMap` (an event it emits, in `BridgeEventMap`) plus its
   handler on `Plugin`; the frontend calls it through `bridge`.
5. **Transactional installs**: extract to a temp dir, swap atomically; a failed
   install leaves the previous state intact.
6. **Downloaded addon content is data**: never executed.
7. **Deterministic tests**: no network, no wall-clock ordering; providers use
   recorded fixtures.
8. **Logging**: engine logs structured to stderr (`console.error`); never log
   tokens, cookies, secrets or URLs containing keys.

## UI changes

Before editing UI under `src/`, find the change in the task router of
`docs/ui/README.md` and apply every rule its row names. `src/AGENTS.md`
holds the MUST rules that cost rework most often.

## Toolchain

Dependencies live in `flake.nix` (`nix develop`); `make` enters that shell
itself. When `make` is not on PATH, run `nix develop -c make <targets>`.
Before every commit: `make lint typecheck test build`. A tool needed
once goes through `nix shell nixpkgs#<pkg> -c …`; a tool needed again goes into
`flake.nix` with a comment saying why.

## The owner's Steam Deck

Outside a test request, the Deck is read-only.

When the owner asks to test, verify or check anything on the Deck (or "on
device"), that request is standing approval to wake it automatically with
Wake-on-LAN, deploy our plugin, read state remotely, and drive the UI. Run the `deck-test` skill
(`.claude/skills/deck-test/SKILL.md`). Changes stay inside the WoW
installation (`~/Applications/World of Warcraft/`) and our plugin's files
(`~/homebrew/{plugins,data,logs}/wowdeck/`). Steam, Decky and other
plugins' settings, system files and sudo stay untouched.

## The owner's DroidDeck phone

The arm64 test device: an Android phone running DroidDeck (Steam and Decky
in a proot container). The same rule holds: read-only outside a test
request, and a request to test on the phone, on DroidDeck or on arm64 is
standing approval to deploy our plugin, read state and drive the UI. Run the
`droiddeck-test` skill. It is the owner's daily phone: ask before every
Steam session stop or start. Changes stay inside our plugin's files and data
in the container.

## Commits

Small, functional commits scoped by area (e.g. "Get Addons: …", "docs: …").

## Finishing an `/implement` run

The run is not done until all three happen:

1. Commit the code **and** every doc it touched (`CHANGELOG.md`, `GLOSSARY.md`,
   `docs/adr/`, `docs/regression-test-plan.md`). No tracked file stays modified.
2. Close the ticket yourself with `gh issue close` (comment format:
   `docs/agents/issue-tracker.md`, "When a ticket closes"). Close the parent
   spec too when this was its last ticket.
3. State the ticket's status in the reply, before the seam line: "Closed
   #n", or, when you keep it open, "#n stays open because …; it closes when
   … / you need to …".

Keeping a ticket open is allowed when closing would be wrong. You must say
why and what closes it. Never leave a ticket open without saying so, and
never suggest the next ticket while one is dangling.

## Changelog

`CHANGELOG.md` is the players' release notes. Before editing it, read
`docs/changelog.md`. Write each line as one short sentence, about 15 words
at most. Add the line in the commit that makes the change
visible. One feature gets one line, however many tickets build it: a later
ticket of the same feature edits that line instead of adding one. A line
describes a change from the newest stable release: a fix to something that
is not in that release gets no line. Before `/pr`, and again on the release
PR, run the checks in `docs/changelog.md` "Checking the changelog".

## Branching and merging

Work flows feature branch → `next` → `main`:

- `main` is what users have: it equals the newest published release and
  receives `next` only at release time.
- `next` is the repo's default branch, so contributors' forks and PRs land
  there, and it carries all in-progress work. Feature branches branch off
  it and PR back into it; `main` receives only releases.
- A branch carries its own tickets' work. Anything else (docs, tooling,
  the release flow) goes on its own branch off `next`.
- Merging into `main` publishes the release: `release.yml` tags and
  publishes it with no further step. Before merging a PR into `main`,
  its "Release gate" check must pass: version bumped, changelog section
  written, `[Unreleased]` empty. Never merge it with a red or missing
  check. Full flow: `docs/development.md` "Releases".

Merge PRs with a merge commit, not squash-merge. Before merging, squash
the branch down to a few meaningful commits with imperative subjects
(interactive rebase; one commit is fine for a small PR). Never mention this policy in commit
messages or PR descriptions — the owner asks for it per PR.

A PR from an outside contributor keeps their commits as they made them:
squash, reword or re-author them only when the owner says so for that PR.
Your fixes go on top as separate commits. Credit the PR author in the
merge commit, even when their commits name only their coding agent: merge
with `gh pr merge <n> --merge --body` (the T3 merge tool takes no message)
and end the body with
`Co-authored-by: <name> <<id>+<login>@users.noreply.github.com>`, where
`gh api users/<login> --jq .id` gives the id.

After a PR merges into `next`, run `make tidy` (dry run; `APPLY=1`
removes). Never decide by hand whether a branch is merged. Worktree
placement and the verdicts: `docs/development.md` "Branches and worktrees".

## Agent skills

### Sub-agents under Codex

Codex here runs on ChatGPT sharing, which rejects Codex's native sub-agents
(`spawn_agent` and the other multi-agent tools). The rejected item stays in
the thread's history, so every later turn fails too. Under Codex, never use
them. Wherever a skill says sub-agent, background agent or subagent:

- use T3 Code's `delegate_task` when it is available, with a self-contained
  brief; pass `mode: "wait"` when this turn needs the report;
- otherwise do the work yourself in this thread, one task after another.

### Writing

Markdown people read (`README.md`, `CHANGELOG.md`,
`THIRD_PARTY_NOTICES.md`, `docs/` outside `docs/agents/`) goes through
`unslop` before it is committed. Markdown agents read (`AGENTS.md`,
`CLAUDE.md`, `.claude/skills/`, `docs/agents/`) follows
`writing-for-agents`.

### Issue tracker

GitHub Issues for finished work (`/to-spec`, `/to-tickets`, `/triage`);
`.scratch/` (git-ignored) for drafts that outlive a session. Commits for a
ticket say `Refs #<n>`; closing it is part of "Finishing an `/implement`
run" above. Details in `docs/agents/issue-tracker.md`.

### PR screenshots

A PR that changes what a player sees carries screenshots of it. Read
`docs/agents/pr-screenshots.md` before writing such a PR's body, and before
uploading any image to GitHub.

### Triage labels

The five default labels, on GitHub only. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `GLOSSARY.md` plus `docs/adr/`. See `docs/agents/domain.md`.

### Workflow seams

When a skill finishes, or the last item of a report, ticket set or
checklist is done, end the reply with a seam line: what finished, and the
next skill to run, prefixed with `/clear` when that step starts on new
material (a new ticket or spec) rather than the work already loaded.
Read `docs/agents/workflow.md` before every seam line and take "Next" from
its map row; never from memory. It also holds the `**Done:**` /
`**Next:**` format and the clearing and thread-settling rules.
