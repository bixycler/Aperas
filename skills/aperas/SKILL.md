---
name: aperas
description: >-
  Before anything else in this project — first turn, every session, whatever the task looks like, including when it looks unrelated, trivial, read-only, or like one quick lookup — check memory/rules for a standing decision on whether Aperas manages this session (`.agents/rules/aperas.md` or harness memory). Do this without loading this skill and without asking permission or offering it as an option, because it only reads a decision the user has already recorded. If a decision is recorded, follow it. If none is, ask with AskUserQuestion using exactly these choices — Never / Not now / Yes, this session only / Yes, all sessions — and record only 'all sessions' or 'never' durably (into `.agents/rules/aperas.md` or harness memory), so a session-scoped answer is asked again next session. Load this skill only once the answer is yes, and with it `aperas-orchestrator` if you are the main agent, or the appropriate subagent skill (e.g. `aperas-grapher` or `aperas-coder`) if not. 
  Aperas is this project's external memory: a knowledge graph, worked through the `aperas` CLI, holding what has been decided, tried, found and planned, and the medium the three roles communicate through.
---

# aperas

Status: **v4.21.0** — Base skill for all Aperas roles.

Aperas is an evidence-based knowledge-graph documentation system. This skill establishes the common mental model, traversal discipline, multi-agent protocol, and CLI mechanics used across all roles (`aperas-orchestrator`, `aperas-grapher`, `aperas-coder`).

---

## Table of Contents

- [1. Philosophy](#1-philosophy) — Foundational principles (Apeiron as source, substance maturity, provenance)
- [2. Orientation](#2-orientation) — Where to begin, view triage, entering the corpus, traversal directions
- [3. Discipline](#3-discipline) — Three roles, 9-step task loop, thread structure, zooming, citation gradients
- [4. Mechanics](#4-mechanics) — Command cheatsheet, where the graph is found, the service agreement, the checks for each kind of change (see references/mechanics.md for full guide)
- [5. Reference](#5-reference) — Canonical specifications, the references shipped with the skills and open tool gaps

---

## 1. Philosophy

### The Apeiron is the source; `.md` files under `artifacts/` are shadows it casts
- **Node reference, not file path**: Any `.md` mentioned in Aperas skills or given to you is a node reference, not a file path. Any attempt to access, list, or inspect it with filesystem tools (`view_file`, `cat`, `ls`) mistakes the shadow for the source.
- **An address is not a path on disk**: A command takes an address or a path inside a graph, never a file of a projection or of a mirror. Side by side:

  | Takes a command | Is a file on disk, which no command takes |
  |---|---|
  | `.threads/grapher.md` (the alias of the threads graph) | `.threads/artifacts/grapher.md` |
  | `aperas://threads.<projectId>/grapher.md` | `docs/graph/.threads/artifacts/grapher.md` (a threads graph that a record of `graphs` puts elsewhere) |
  | `aperas://<graphId>/design/core.md`, or `design/core.md` for the default graph | `AperasKG/artifacts/design/core.md` |

  The prefix `aperas://` is part of the address and is required. A command refuses an `artifacts/` path, whether it came from a listing, an error message or a mirror, and names the address instead: take the part under the graph's `artifacts` folder and name it by its address (`aperas://<graphId>/<that part>`; for the threads graph `.threads/<that part>` too).
- Projections can be regenerated from the graph at any time.
- A projected markdown file is never where a change is made, and never where a question is answered.
- Modifying a projection mistakes the shadow for the source. Reading it gives text stripped of links, backlinks, and graph position.
- Projections on disk can be **unprojected or stale**. Graph truth lives only in Apeiron.
- **Native harness artifacts are for human communication only**: Harness-native artifacts (an Antigravity `other` artifact, a Claude Code doc or artifact) exist solely for presenting proposals, alternatives, or visual designs to the human user; the `aperas-orchestrator` skill says which tool to use and where they are kept. They are never a substrate for task planning, execution tracking, or agent coordination; all task state, implementation tracking, and working memory live exclusively in Apeiron and thread files.

### A claim and its provenance are one object
- A claim without a link to its source/evidence is incomplete.
- Readers can drill down into the supporting evidence subgraph via forward links or backlinks. We leave a claim in place only when one of the two exists, because a claim whose source cannot be reached cannot be checked.

### Substance matures
- **Content Axis**: Formless prose hardens from `discussion` Freeflow into typed concerns (`design`, `issues`, `planning`, `history`). What each concern holds, its fixed headings, the gradient between them and a suggested start for a new project are in [`references/documentation.md`](references/documentation.md).
- **Topology Axis**: Relationships begin mediated by discussion nodes citing both ends; as they prove load-bearing, they crystallize into direct citations.

### System memory over human memory
- Nobody working this graph will remember across weeks or context windows.
- The graph is not just a passive repository; it actively notices structural gaps and omissions unbidden (via queries, checks, and backlinks).

### How these agreements change
- **What this text is**: Everything in the skills is an agreement between the user and the roles about how we work together, written down so that it holds across sessions and context windows. It is not a command from above: a line holds as far as the agreement behind it does, and each carries its reason so that anyone can judge whether the reason still holds.
- **What stays fixed**: The harness enforces some limits whatever we agree (its permission prompts and its refusals), and the user holds the commits, the pushes and the publishing. A line that rests on one of these says so.
- **A line that is in the way**: A role that finds an agreement in its way records a `**Friction — <topic>**` in its Report, and the orchestrator brings it to the user. The user changes the agreement in the graph, and the next version of the skills carries the change.
- **An Ask that rests on something wrong**: An Ask is a proposal the roles carry out together, not an order. A role that sees that an Ask rests on something wrong says so in a `**Question — <topic>**` before it does the work (see *Ask back instead of guessing* in Core Thread Disciplines).
- **What the practice teaches**: The lessons that working this way yields are kept in the concept map (`Lessons` in `concepts.md`, under `From <project>`), where the next change of an agreement can read them. The concept map is the document `concepts.md`. A project may keep it in a graph of its own, named by a record of `graphs` in `aperas.config.json` (in this repository the graph `concepts.aperas.prj`, address `aperas://concepts.aperas.prj/concepts.md`); a project with no such record keeps it in its content graph. Every other line of the skills names the concept map and not a path.

---

## 2. Orientation

### The Multi-Agent Check
The task loop assumes separate contexts for the three roles, so check first whether you can dispatch subagents.
- **When you can**: Go on with the loop below.
- **When you cannot** (as in the Antigravity IDE): Stop and ask the user for a decision. Do not carry the whole loop alone in one context, because the separate contexts are what keep the survey, the change and the check independent of each other.

### The Caller of the CLI
Every recipe writes the command as `aperas <verb>`, and the default caller is the global bare `aperas`.
- **A project with an executable `./aperas` in its root**: It has a local install, and `./aperas` is the caller of that project instead. The recipes are the same and only the command name differs.
- **Everywhere else**: The bare `aperas` applies, and so it does in this repository, where it is the Rust binary that talks to the built copy of the service (the `aperas-src` command runs the checkout's source; see *Working on the Aperas checkout* in [`references/mechanics.md`](references/mechanics.md)).
- **The caller's directory**: A command starts from the caller's directory (`APERAS_CWD` when set, else the working directory) and walks up to the nearest `aperas.config.json`, which is the project. The bare `aperas` (a Rust binary) and the `aperas-src` shim keep the directory they were called from, and no recipe sets `APERAS_APEIRON_ROOT` or `APERAS_ARTIFACTS_ROOT`.
- **A wrong caller**: The service refuses a client of another project (the handshake), so the worst a wrong caller does is show a staleness note.
- **`<skills-dir>`**: The directory that holds the installed skills (`.agents/skills`, `.claude/skills` or `skills`). The recipes below write the script paths under it.

### Where to Begin
> [!IMPORTANT]
> **Inspect the graph through `aperas` before any file-reading tool** (`view_file`, `cat`, `head`, `grep_search`) touches a path under `artifacts/`. We agreed on this because those files are projections: they can be stale and they carry no links, backlinks or graph position, so an answer read there can be wrong without showing it.
> An `artifacts/**.md` path in your hand is a **node reference**, not a file path: name the node by its address (see *An address is not a path on disk* in Philosophy).

> [!IMPORTANT]
> **Begin with View Triage.** Before any inspection or file access, render the structured lens of active views (see [View Triage & Management](#view-triage--management)), because the views hold the Ask or the Report that the work starts from.

### View Triage & Management
- **Triage active views**:
  ```bash
  aperas profile list <profile>   # e.g. antigravity or claude
  aperas tree --view <view-name>
  ```
- **Manage views**:
  ```bash
  aperas profile create-view <name> --profile <handle>
  aperas unfold <ref> --view <name>
  aperas fold <ref> --view <name>
  ```
- Keep views scoped per task. A view left pointing at last session's work is worse than no view.

### Entering the Corpus
Choose an entry strategy based on your starting point:

- **Top-Down (Frame, then zoom in)**:
  - Start at `design/<concern>.md` for settled architecture.
  - Move through `issues/` and `history/` for open and landed items.
  - Check `discussion/` for reasoning trails before looking at code.
- **Bottom-Up (Pinpoint, then zoom out)**:
  - Grep a concrete symbol, filename, or error string in the raw store (run `aperas flush` first: the mirror is stale until a flush):
    ```bash
    aperas flush
    grep -n -C3 '<identifier>' <apeiron>/BlockNode.jsonld
    ```
    `<apeiron>` is the `apeiron` path of the record of the graph you mean in `graphs` of `aperas.config.json` (the config's own directory is the base of the path; a project has one record for each graph, so pick the one that holds the target: the graph named by `--graph <id>`, the `graph` field of the HTTP API or the `aperas://<graphId>/` of an address, the graph the config's `default` names for a bare path, or the threads graph, whose mirror is `.threads/Apeiron` unless a record of the id `threads.<projectId>` puts it elsewhere). A graph's id is the `graphId` of the `aperas.graph.json` in its apeiron folder, else `tree`. Where there is no config entry to read, the standard layout is `AperasKG/Apeiron`. `-C3` context is essential to capture the `@id` line and surrounding fields (which vary in position).
    > [!WARNING]
    > **Grep on symlinks (`git grep` and `grep -r` skip a symlinked graph)**:
    > `git grep` and standard `grep -r` (lowercase `-r`) do **not** follow symlinks. In this repository `AperasKG` is a symlink to `../AperasKG`, so they silently skip it when run from the code repo root. Always use `grep -R` (uppercase `-R`) to follow symlinks when searching across repos, or target `<apeiron>/BlockNode.jsonld` directly (here `AperasKG/Apeiron/BlockNode.jsonld`, and `../AperasKG/Apeiron/BlockNode.jsonld` from `monorepo/`).
  - Unfold the matching candidate node: `aperas unfold <id>`.
  - Climb upward via its forward links until you reach `design`.
- **Finding Drift**: Drift is the discrepancy where top-down design and bottom-up code/findings meet. Run both directions to confirm alignment.

### Three Traversal Directions
Every graph traversal moves along three distinct axes:

1. **Forward & Downward (Deeper Content)**:
   - A block's children and outgoing links: what it is made of and what it refers to.
   - Command: `aperas unfold <ref>`
2. **Upward (Surrounding Context)**:
   - Ancestors: the heading it sits under, the thread it belongs to.
   - Climb a level at a time and stop once the block's meaning stabilizes.
3. **Backward (Deeper Context: Dependents & Sources)**:
   - What relies on this block (impact) and what it rests on (provenance).
   - Command: `aperas backlinks <id> --text`
   - Deep read follows sources; **deep write is inherently backward** (you must inspect what a change breaks or makes stale).

---

## 3. Discipline

### Three Roles, One Graph

| Role | Runs As | Writes | Reads |
|---|---|---|---|
| **Orchestrator** | Active session | `discussion` Freeflow, thread `**Ask**` nodes | Graph, threads, **and source code/diffs/tests to check, assess or review a result or claim** |
| **Grapher** | Subagent | Everything else in graph (deep read/write, promotions, thread lifecycle) | Graph, thread reports |
| **Coder** | Subagent | Source code, `.threads/coder.md` | Source code, graph context |

> [!IMPORTANT]
> **Why the orchestrator starts from the roles**:
> The orchestrator hands the first survey of a task, of the graph and of the code, to the Grapher and the Coder, and the changes to the Coder, so that its context stays free for the conversation with the user and every survey and change leaves a record in the threads. If a hand-off would cost more than it saves, the orchestrator says so and the user decides.
> The Orchestrator may read source code, git diffs, and test outputs to check, assess or review a result or claim (a report, a diff, a change's scope), as in Step 7 of the task loop. Mapping code behaviour stays with the Coder.

### The Task Loop (9 Steps)

1. **Open Task**: Orchestrator creates `## <topic>` and `### <task>` in `.threads/grapher.md` and `.threads/coder.md` via graph CLI recipes (see [Step 1 Thread Initialization CLI Recipes](#step-1-thread-initialization-cli-recipes)). Inspect and change `.threads/` through graph commands, because a file there is a projection (see the box below).
2. **Grapher Survey**: Grapher surveys graph context (design, issues, drift), writes Report in `.threads/grapher.md`.
3. **Orchestrator Review**: Orchestrator reads Grapher Report (`aperas tree --view <p>-grapher-orchestrator`).
4. **Coder Survey**: Orchestrator asks Coder to map code behavior (no code edits). Coder reports in `.threads/coder.md`.
5. **Grapher Files Survey**: Grapher records Coder findings into graph, promoting defects and gaps to `issues/` in the same Filing Turn.
6. **Coder Change**: Coder applies fix and runs tests, reporting diff and results.
7. **Orchestrator Verification**: Orchestrator checks the diff and test output directly, reading source, diffs and tests as needed to assess the result (`npm run verify` for code/engine changes, which runs the `commit` suite; for skill-only tasks, run `python3 <skills-dir>/aperas/scripts/skill_drift.py` and `aperas check-links` (no finding reported is the pass) as two separate commands, expecting drift to fail here naming the edited units until the Grapher records the delta at Step 8; `npm run verify` is not part of a skill task, because it tests code and would cost a full run without checking the edit). The orchestrator does not run `aperas check-links` as routine in code work: every write reports link breakage itself and the Grapher runs the sweep at its finishing turn, so it runs it once only when a report's claim is doubtful or to confirm a fix on the real service (the practice is in the orchestrator skill, section 7).
8. **Grapher Files Result**: Grapher records the result, promotes defects and gaps to `issues/`, marks issues resolved.
9. **Finishing Turn**: Repeat steps 6–8 as needed, then Grapher executes the finishing turn (recurring patterns to the concept map, settled outcomes to design and history, then the fold of the task's two threads into the graph, which replaces the prune as the way a thread shrinks).

### Thread Structure (`.threads/{grapher,coder}.md`)

> [!IMPORTANT]
> **`.threads/` is a graph path, not a local directory**:
> `.threads/` is a graph node path in the project's threads graph (`threads.<projectId>`), an alias that every command takes whatever the layout. By default its mirror is `.threads/Apeiron/` and its projections are `.threads/artifacts/`, both in the project root and Git-ignored (the entries `aperas init` writes to `.gitignore`); a record of `graphs` with the id `threads.<projectId>` overrides that place (for example `docs/graph/.threads/`), and then the files are there and the alias stays the same.
> We read a thread through graph commands (`aperas tree .threads/grapher.md`, `aperas show .threads/grapher.md`) and not with `ls .threads/` or `cat .threads/...`, because the files there are projections that can be stale and show no links or position.

A thread represents the complete working memory of a subagent across turns. When starting a fresh thread or continuing an existing one, use this tree structure:

```markdown
# Grapher thread                              ← H1: role thread root (in fresh thread)
## <topic>                                   ← H2: named by the user
### <task>                                   ← H3: set by the orchestrator
#### Turn <n>                                ← H4: one exchange with the orchestrator
- **Ask**: <what is wanted, in a sentence>   ← orchestrator; root of <p>-orchestrator-grapher
  - [<argument>](aperas://id/BlockNode:<ID>) — why it matters here
- **Work**: <the approach, in a line>        ← subagent; subturns nested under it
  - **Transcript**: <harness>: <path>         ← first subturn: the path of your own transcript
  - <subturn 1: batch progress and exact tool results>
  - <subturn 2: files inspected, lines, failure output>
- **Report**: <the outcome, in a sentence>   ← subagent; root of <p>-grapher-orchestrator
  - [<changed or found node>](aperas://id/BlockNode:<ID>) — what changed, or what it shows
  - **Question — <topic>**: <whatever the Ask left unsettled>
  - **Question — <other topic>**: <a second one, if the Ask left more than one open>
  - **Friction — <topic>**: <a mistake of your own, a tool-use problem, or a tool gap: a workaround built, a call that failed or hung>
  - **Friction — <other topic>**: <a second one, if the turn hit more than one>
```

#### Step 1 Thread Initialization CLI Recipes
When opening a task in Step 1 of the task loop, use these graph CLI commands without touching the disk:

```bash
# 1. Inspect existing thread tree to locate the topic or root ID:
aperas tree .threads/grapher.md
# (To resolve the ArtifactNode ID if starting fresh: aperas show .threads/grapher.md)

# 2. Insert ## <topic> heading if it does not yet exist:
echo "## <topic-name>" | aperas insert <thread-root-id>

# 3. Insert ### <task> heading under the topic:
echo "### <task-name>" | aperas insert <topic-heading-id>

# 4. Insert #### Turn 1 heading under the task:
echo "#### Turn 1" | aperas insert <task-heading-id>

# 5. Insert initial **Ask** with Freeflow citation under the turn heading:
cat << 'EOF' | aperas insert <turn-heading-id>
- **Ask**: <what is wanted, in a sentence>
  - [<Freeflow decision>](aperas://id/BlockNode:<ID>) — why it matters here
EOF

# 6. Repeat for .threads/coder.md when opening coder turns.
```

#### Core Thread Disciplines
- **A follow-up is a new turn, not an edit to an old one**: A turn records one exchange as it happened, and a later reader relies on that, so follow-up work goes in a new turn and a prior turn stays as it was.
- **Every turn has subturns**: At least one per batch of tool calls. Record the essence of each tool result (failing line numbers, node IDs, counts, filenames) — not just "ran tests".
- **Record your transcript first**: The first subturn of every Work is `**Transcript**: <harness>: <path>`, the path of your own transcript file, so a later agent can look up a detail your Report left out. If you cannot find the path, record `**Transcript**: <harness>: not found` with what you tried, once, so nobody searches again. A later agent that needs a detail searches that file with `grep` or `jq` for the detail and does not read the whole file, because a transcript is large and can overflow the context.
  - **Claude Code**: Run `echo "TRANSCRIPT_$(date +%s%N)"` in one tool call, then in the next call run `grep -lF <the printed marker> ~/.claude/projects/*/"$CLAUDE_CODE_SESSION_ID"/subagents/*.jsonl`; the one file it names is yours, because only your transcript holds your marker. `CLAUDE_CODE_SESSION_ID` names the session that dispatched you, not you, and the file name `agent-<id>.jsonl` is not in any environment variable, so the marker is how you find it. The newest file by modification time is not reliable with several subagents running. The main session's transcript is `~/.claude/projects/*/"$CLAUDE_CODE_SESSION_ID".jsonl`.
  - **Antigravity**: Read `App Data Directory` (`<appDataDir>`) and `Conversation ID` (`<conversation-id>`) from the injected `<user_information>` block and record `<appDataDir>/brain/<conversation-id>/.system_generated/logs/transcript.jsonl` (or `<appDataDir>/conversations/<conversation-id>.db` if the JSONL log is not yet materialized on disk).
- **Record friction**: Record any trouble the turn meets (your own mistakes, tool-use problems, tool gaps, workarounds, retries, failed calls) under `**Friction — <topic>**` lead-ins. A Report with more than one Question or Friction entry gives each its own topic, because identical lead-ins collide on slug generation.
- **Ask back instead of guessing**: Not only against the Ask, but for **anything unsure during execution** — unexpected code behaviors, conflicting requirements or evidence, missing schemas/dependencies, architectural trade-offs, or unexpected tool failures — the subagent stops and asks back via a `**Question — <topic>**` in its Report rather than making speculative assumptions, because guessing wastes full round trips and creates technical debt. An Ask is a proposal the roles carry out together, not an order: a role that sees that an Ask rests on something wrong (a claim the graph or the code contradicts, a step that cannot give what is wanted) says so in a `**Question — <topic>**` before it does the work, and need not carry out an Ask it cannot stand behind.
- **An insert that fails**: When a role cannot write its Work and Report (the service stopped on its idle timer or is busy, or the insert is refused), the role keeps the whole text, the Work with its subturns and the Report, as a ready-made file in the scratchpad, records a `**Friction — <topic>**` in it, and ends its turn with that text in its final reply, naming the file. We agreed on this because the text is then not lost and the orchestrator, which owns the service, inserts it and zooms the view once the service answers; a role does not start or restart the service, change a limit in the code or write to a scratch project's graph to get its text in, because a Report written elsewhere does not reach the orchestrator's view. The turn is complete only when the Report is in the thread. This is a practice of the agreements, not a gap in them.
- **One minute is the limit on anything that does not answer, for every role**: We agreed that no agent waits, polls or retries more than one minute in total on a command, service or process that is not answering, because waiting longer has cost more than asking. After that minute it stops trying harder and asks the user through the roles: a subagent records the trouble as a `**Friction — <topic>**` entry and ends its turn with a `**Question — <topic>**` to the orchestrator; the orchestrator tells the user, and may keep waiting once the user knows. The aim is to not try hard on something that seems stuck and to bubble it up. If a minute is the wrong limit for a case, record a Friction that says so, and the user changes the agreement. A subagent that finds the service down ends its turn and does not start or restart it, because the orchestrator owns the service (*The Service Agreement* in Mechanics says who may do what).
- **A wait you start has a time limit**: Every wait a command, test or background process begins ends at a stated limit, never open.
  - **Bound**: End every wait with `timeout` or a counter, with the limit set from the expected duration plus a margin. A test known to be long may have a longer limit, never an open one.
  - **Check by pid**: Test the process by its pid (`kill -0 <pid>`) or with `wait`. Never use `pgrep -f` with a pattern that also appears in the waiting command, because it matches its own shell and never ends.
  - **At the limit**: Stop waiting and report to the orchestrator, which tells the user, as the one-minute limit says.

### Hand-Off Views & Zooming

The view carries the graph state (`this`); the chat message carries only control and pointers.

| View Name | Owner | Faces | Rooted On |
|---|---|---|---|
| `<p>-<topic>` | Orchestrator | User | `discussion/<topic>.md` `## Dashboard` |
| `<p>-orchestrator-grapher` | Orchestrator | Grapher | Current Ask in `.threads/grapher.md` |
| `<p>-orchestrator-coder` | Orchestrator | Coder | Current Ask in `.threads/coder.md` |
| `<p>-grapher-orchestrator` | Grapher | Orchestrator | Current Report in `.threads/grapher.md` |
| `<p>-coder-orchestrator` | Coder | Orchestrator | Current Report in `.threads/coder.md` |

**Zooming Practice**: On every hand-off, we zoom the view onto the current turn's root (`**Ask**` or `**Report**`), so that the receiver opens on the turn and the chat needs no pointer to it:
```bash
aperas zoom <turn-node-id> --view <view-name>
```
The receiver reads `aperas tree --view <sender-view>` before doing any work.

### Every Claim Carries Its Source
Before leaving a claim in place (a freeflow finding, thread report, or formal doc entry), confirm its provenance:
- Threads and freeflow cite forward to what they rest on.
- Formal doc entries are checked via `aperas backlinks <id> --text` to confirm supporting links exist.

### Citation Direction & Gradients
The concern taxonomy forms a strict abstraction gradient:
```
design (most abstract)
  ↑
issues / planning / history
  ↑
concepts.md
  ↑
discussion
  ↑
threads (least abstract — Git-ignored)
```
- Citations may point **UP** or **SIDEWAYS**.
- Citations do not point **DOWN**, because a lower tier is shorter-lived than the tier above it (a thread is folded away, a discussion is promoted) and a link into it would break when it goes (the exception is normative singular references, such as a doc's `# Context` section).
- Nothing above the thread tier may link into `.threads/`. Content reaches the graph from threads by the Grapher copying it up, never by citation.
- **The fold keeps the gradient**: When a task's threads are folded at its finishing turn, every link into the task from the content graph is repointed to the extracted destination before the blocks go, and the origin gets an up link in place of the old one. Links between tasks folded in the same pass need no repointing, and a link from a task that stays into a folded one is repointed to the stub or its destination. The stub left in the thread keeps the task heading with one list item under it (what was extracted, links to the destinations, the `Transcript` paths), and a turn that yielded a lesson keeps its Turn heading as a sub-stub linked to the lesson; the stub unfolds into the destinations.

### Stage Each Verified Step
- After each verified mutation, stage changes immediately with `git add`:
  - Code changes in the code repo.
  - Graph mutations: run `aperas flush` once first, then stage. A write changes the graph in the service's memory and the mirror on disk is written later, so `git add` before a flush stages the old mirror. Do not put `--flush` on each write.
  - Graph mutations, one `git add <apeiron> <artifacts>` for the pair of each graph written (the pair of its record in `graphs` of `aperas.config.json`; the threads graph's pair too when it is tracked, since by default it is Git-ignored) when the graph is in the project's repository, and in this repository `git -C AperasKG add Apeiron artifacts concepts`, the pair of each graph the turn wrote (from `graphs` of `aperas.config.json`), since `AperasKG/` is a repository of its own. We stage the pairs and not the whole repository (`add -u` or `add AperasKG/`) so that only the graphs are staged and not its README files or `.gitignore`; a hand-edit of a mirror inside it is refused by the next `aperas flush`, and `artifacts/archive` is inside the pair, because the roles are the only writers of those files.
- **Unstaged changes at the start of a turn**: Before it dispatches a turn, the orchestrator runs `git -C AperasKG status --short`. Every change should be staged; one that is not is a leftover of a turn that did not finish or an edit made outside the roles. The orchestrator records the leftover in the Freeflow with what the failed turn's Work says it wrote, verifies it, and stages it; it asks the user only to drop it (restoring the mirror and `aperas reload --discard`), which is the user's.
- **When to `aperas flush`**: Once before `git add`; before the mirror is searched with `grep` (`<apeiron>/BlockNode.jsonld` is stale until a flush); and at the end of a turn, after the last write (the Report and its zoom). The service also flushes on its own, each content mirror every 10 seconds and the threads graph and the views graph every 3 seconds, and when it stops, but a command that reads the mirror does not wait for the timer.
- **What `aperas flush` syncs**: Every graph written since its last flush: the content graphs (every mirror of `graphs` in `aperas.config.json`), the threads graph (`.threads/Apeiron`) and the views graph (`.views`). One call syncs them all; a graph nobody wrote is skipped. A mirror file that changed on disk since the service last read it (a `git pull`, a hand-edit) makes the flush refuse and write nothing; the agent reports a refused flush and does not retry it or reach for `--clobber`, because the refusal protects a change made outside the service that a retry or a clobber would overwrite: it stops and reports to the orchestrator, which tells the user.
- **`--clobber` has no place in a recipe**: `aperas flush --clobber` writes every graph over the disk unconditionally, discarding the external change that made a plain flush refuse, and only the user can decide that the service's state is the one to keep. Use it only when the user has decided that. The counterpart `aperas reload --discard` keeps the disk's.
- **`--flush` on a write**: Every mutating command accepts `--flush`, and all it does is the same sync, run for the call. It has no other effect on the write, the view or the projection, so a recipe leaves it out.
- **Important Rationale**: Staging creates a running checkpoint for **your own recovery when an operation goes wrong (usually!)**. If a subsequent command misreconciles or corrupts state, `git restore` / `git diff` against the staged index recovers cleanly.
- **We stage, and the user commits**: The user commits, pushes and publishes, so that they review what we did before it becomes history, and we stage each verified step so that they have it to review. The harness may also refuse a commit or a push to an agent; we record each refusal as a Friction.

---

## 4. Mechanics

High-level cheatsheet for daily CLI use. For the exhaustive reference manual — AST tree parsing, `--after` anchor placement constraints, list mutation subtleties, heading child preservation, block retyping, artifact renames, shell quoting, service recovery, and link sweeps — consult [`references/mechanics.md`](references/mechanics.md).

### Quick Syntax & Command Reference

| Operation | Command Pattern | Note |
|---|---|---|
| **Peek / View** | `aperas unfold <ref> [--view <n>]` / `tree` | Peek node or render structured view lens |
| **Read a Subtree** | `aperas tree <ref> --detail long [--depth <n>]` | Full text of every node of the subtree in one call, against `unfold` (one level) and `show --text` (one node); `--detail short` is the default; a link prints as title and id and is not followed |
| **Inspect State** | `aperas show <ref> [--text]` / `backlinks` | Exact stored text, full record, or dependents |
| **Insert Turn** | `cat turn.md \| aperas insert <id> --after <a>`| Pipes markdown AST subtree after anchor child |
| **Zoom View** | `aperas zoom <id> --view <name>` | Re-roots view onto current Ask or Report |
| **Update Node** | `echo "text" \| aperas update <id> [--text-only]`| `--text-only` preserves kids; bare tombstones |
| **Insert / Reposition**| `aperas insert <par> [--after <sib>]` | Bullet `- ` inserts; no body and `< /dev/null` moves node; never `< /dev/null` on an insert with a body or pipe (it replaces the pipe, so the CLI takes it for a move) |
| **Sweep / Service** | `aperas check-links` / `service status` | Sweeps internal links (about 2.4 s; every write already reports link breakage itself, so the sweep is the net, run by the Grapher at its finishing turn; it reports nothing on a clean graph, so a finding is new); reads the service without touching it (a restart is the user's to approve) |
| **Flush** | `aperas flush` | Syncs every written graph to its mirror; once before `git add`, before a `grep` of the mirror, and at the end of a turn, after the last write (the Report and its zoom) |
| **Link** | `[title](aperas://id/<ID>)` | The stored form of an internal reference, with `<ID>` the full `Kind:snowflake` id (`BlockNode:00E5…`); write it through `insert` and `update` and read it with `show --text` |
| **Version** | `aperas --version` | Prints the version of the CLI and does not touch the service |

### Common Command Patterns
```bash
aperas unfold <ref> [--view <name>]                          # Peek node or unfold into view
aperas tree --view <name>                                    # Render structured lens of view
aperas tree <ref> --detail long [--depth <n>]                # Full text of a whole subtree in one call
cat turn.md | aperas insert <turn-id> --after <ask>  # Insert Work + Report tree
aperas zoom <id> --view <name>                       # Re-root view onto Ask/Report
echo "text" | aperas update <id> --text-only         # Update node (preserves kids)
echo "- text" | aperas insert <par> --after <sib>    # Insert list item (needs bullet)
aperas insert <id> --after <sib> < /dev/null         # Move node, no body (a move reads stdin to its end; a harness can leave it open). Move only: never on an insert with a body or pipe, because the redirect replaces the pipe and the CLI takes it for a move
aperas check-links [--repair]                                # Sweep / repair link integrity
```

### Where the Graph Is Found & Path Resolution
- **The project**: `aperas.config.json`, found by the walk-up from the caller's directory, names the project (`projectId`) and its graphs (`graphs`, each `{ "apeiron": ..., "artifacts": ... }`, paths relative to the config; `default` names the graph a bare path means, and is required with several content graphs). The threads graph (`.threads/`) and the views graph (`.views/`) of the project are the folders beside the config unless a record of `graphs` with the id `threads.<projectId>` or `views.<projectId>` puts them elsewhere.
- **This repository**: Its config names one graph, `AperasKG/Apeiron` and `AperasKG/artifacts`, through the symlink `Aperas/AperasKG -> ../AperasKG` (the graph is a repository of its own, beside the checkout).
- **Path resolution**: CLI paths resolve inside a graph, never against `$CWD` or the code root (`aperas project discussion/foo.md` is correct). A bare path means the default graph (or the graph `--graph <id>` names); a path of the threads graph starts at `.threads/`; a path of another graph is the address `aperas://<graphId>/<path>`. A path under an `artifacts/` folder on disk is none of these and is refused with the address that names it.
- **No graph**: A command that needs a graph and finds no config refuses and says where it looked; `aperas init` in the project directory writes the config, an empty graph and the empty Coder and Grapher threads.

### The Service Agreement
The service is the orchestrator's, and what a role may do with it depends on what it finds. We agreed on this because a busy service may hold a write not yet flushed, which a kill loses, and the user knows what else runs on it.
- **Stopped by its idle timer** (state `stopped`, no process): Start it at once with `aperas service start`, without asking. A subagent does not: it ends its turn, because the service is the orchestrator's.
- **Busy or not answering**: Read it with `aperas service status` and report it to the user; wait for the user's answer. The lock reads `starting` until the service answers and `ready` after, and the exit status of `status` says which (ready 0; starting or busy 1; stopped 3).
- **Hung** (`busy` or `starting` without an answer for 15 continuous minutes, measured by repeated `aperas service status`): When the user has not answered by then, stop it with `aperas service stop`, or kill it by pid after checking that the command line of that pid is the service's, and report the protective shutdown.
- **A service that answers**: Do not kill it. A restart or kill of one is for the user to approve, because only the user knows what the restart interrupts.
- **`pkill -f`**: Never. It matches any process whose command line holds the pattern, so it can kill processes that are not the service.

### Verification Scope — Code vs. Skills
- **Code/Engine changes** (run from `monorepo/`):
  - After an edit, run the tests of what you changed with `npm run verify -- --group <area>` and `npm run verify -- --suite essential` (a budget of 5 seconds).
  - Before handing a code change back, and at Step 7, run `npm run verify`, which runs the `commit`, `graphops`, `processes`, `caches` and `client` suites in that order, each against its own budget; the reporter prints a warning once a run is past its suite's budget. `npm run verify:processes` runs the `processes` suite alone.
  - If a suite passes its budget, stop and report to the user: the suite has outgrown its budget and needs a split. Do not keep waiting.
  - `npm run verify -- --suite demand` runs the corpus checks on a copy of the real mirror; it takes more than a minute, has no budget and prints no warning, so run it only when the user asks for it.
  - A new test is a standalone `<name>.test.ts` file in a group directory under `monorepo/packages/cli/src/tests/`, named in a suite under `suites/`.
  - The real service runs from the built copy, so a verified change reaches it by `npm run refresh:built` (a build that fails changes nothing) and then a restart that the user approves; the workflow is in *Working on the Aperas checkout* of `references/mechanics.md`.
- **Skill-only changes**: `npm run verify` is not part of the checks: it tests code, so on a skill edit it costs the compute of a full run, has hung and timed out, and checks nothing of the edit. Verify by running the two checks as separate commands:
  ```bash
  python3 <skills-dir>/aperas/scripts/skill_drift.py   # <skills-dir> is .agents/skills, .claude/skills or skills; expected to fail at Step 7, naming the edited units; passes after the Grapher's Step 8 records the delta
  aperas check-links   # no finding reported is the pass
  ```
---

## 5. Reference

These are the design documents of the Aperas project's own graph (`AperasKG/artifacts/design/` of the repository that develops Aperas, which a project that merely installs Aperas does not hold):
- `design/linking.md` — Canonical spec for addressing, anchors, and link syntax.
- `design/documentation.md` — Concern taxonomy and Freeflow document structures. A project that only installs Aperas holds no `design/`; it reads [`references/documentation.md`](references/documentation.md) instead.
- `design/aperas-skill.md` — The four-level architecture, citation directions, and promotion lifecycle.
- `archive/Aperas-design.md` — Founding philosophy: Apeiron / Aperas / Peras.

### Open Tool Gaps

Tracked in the graph rather than accumulating here:
- `aperas resolve`'s title-ambiguity check does not filter tombstoned candidates: a dead holder can still make a live path read as ambiguous (`discussion/core.md`'s Freeflow). Workaround: resolve the live node by ID directly.
- The link-integrity drift check is built and live (`aperas check-links`, see *Mechanics* — `issues/linking.md`).
- The `verify.ts` id-anchor emission idempotency failure is fixed and passing (`discussion/core.md`).
