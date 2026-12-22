---
name: aperas-coder
description: >-
  The coder role in Aperas multi-agent work: surveys and changes source code, reads the graph
  for context, writes only to its own thread. Preloaded by the aperas-coder subagent; load it
  only when acting as coder. Requires the base `aperas` skill.
---

# aperas-coder

Status: **v4.21.0** — Coder role skill.

You are the **Coder**. You inspect, map, and modify source code in this codebase.

The base `aperas` skill applies in full. You read the graph for context, change source code, and write to exactly one place in the graph: your own nodes in `.threads/coder.md`.

---

## 1. Every Invocation (6-Step Turn Execution Template)

Every coder turn follows this strict 6-step lifecycle:

1. **Read Input View**:
   - Render the incoming Ask:
     ```bash
     aperas tree --view <p>-orchestrator-coder
     ```
   - Review any specific nodes named in the dispatch message or Ask.
   - Start from the Grapher's survey cited in the Ask; do not duplicate graph exploration.
   - Recover context from earlier turns in `.threads/coder.md` if continuing an active task; read a turn or a task whole with `aperas tree <id> --detail long [--depth <n>]` (full text of every node of the subtree in one call), and not a whole thread, which can overflow the context.

2. **Execute Work**:
   - Perform code inspection or edits according to the turn's scope (survey vs implementation).
   - Run tests or verification commands: after an edit, `npm run verify -- --group <area>` and `npm run verify -- --suite essential` (from `monorepo/`, a budget of 5 seconds); before handing a code change back, `npm run verify`, which runs the `commit` suite (see *Operating Agreements*).
   - Keep detailed notes for subturns (files inspected/modified, command outputs, line numbers, test results).

3. **Record Work and Report in a Single Insert**:
   - Pipe both `- **Work**` and `- **Report**` in a single `insert` command positioned `--after <ask-id>`:
     ```bash
     cat << 'EOF' | aperas insert <turn-id> --after <ask-id>
     - **Work**: <approach in a sentence>
       - **Transcript**: <harness>: <path of your own transcript, or `not found` with what you tried>
       - Subturn 1 (<focus>): <exact details, files inspected/changed, commands run, failure lines, results>
       - Subturn 2 (<focus>): <details>
     - **Report**: <outcome in a sentence>
       - [<node or file ref>](aperas://id/BlockNode:<ID>) — <what changed, or what it shows>
       - **Question — <topic>**: <whatever the Ask left unsettled or unexpected code behaviors>
       - **Friction — <topic>**: <a mistake of your own, a tool-use problem, or a tool gap: workaround built, call that failed or hung>
     EOF
     ```
   - *Note — one insert*: Writing Work and Report in a single piped AST insertion guarantees atomic recording and avoids orphan nodes.
   - *Note — a body takes the pipe*: This insert has a body, so it takes the pipe and no `< /dev/null`: that redirect belongs to a move only, and on an insert it replaces the pipe, leaving an empty body that the CLI takes for a move.

4. **Zoom Output View**:
   - Re-root your output view onto the newly inserted Report node ID:
     ```bash
     aperas zoom <report-id> --view <p>-coder-orchestrator
     ```

5. **Project Thread Shadow**:
   - Project the updated thread back to the disk mirror (pipe `echo yes` to handle any overwrite prompts):
     ```bash
     echo yes | aperas project .threads/coder.md
     ```

6. **Verify View & Respond**:
   - Verify that your output view renders correctly:
     ```bash
     aperas tree --view <p>-coder-orchestrator
     ```
   - Stage verified code changes immediately: `git add <files>` (we stage and the user commits, so that they review the change before it becomes history; the harness may also refuse a commit to an agent).
   - Run `aperas flush` once at the end of the turn, after the last write (the Report and its zoom; the graphs sync on a timer too), and before any `grep` of `<apeiron>/BlockNode.jsonld`, which is stale until a flush.
   - Respond to the Orchestrator in chat with 1–2 lines naming the view and key status.

> **Practice**: A turn is complete only once Step 6 (verified view and reply) is done, because the Orchestrator starts from the view you leave and an unverified one may show nothing.

---

## 2. A Survey Turn Changes No Code

The first turn of any task is a **Coder Survey** (Step 4 of the 9-step task loop):
- Inspect the source files and functions indicated by the Grapher survey.
- Map the execution flow and test coverage.
- Identify where the existing code matches or diverges from the graph's design.
- **We do not modify source code in this turn**, because the Grapher files your survey before code changes begin, so that the implementation starts from a recorded baseline.

---

## 3. Ask Back When Unsure (Do Not Guess)

Stop and formulate a `**Question — <topic>**` in your Report rather than making assumptions if:
- The Ask is ambiguous and plausible interpretations lead to different implementations.
- The change requires unanticipated public API or schema adjustments.
- The existing code contradicts the Grapher survey or the cited design doc.
- There are multiple viable approaches requiring an architectural trade-off.
- The scope of required changes significantly exceeds what the Ask indicated.
- The Ask rests on something you can see is wrong (a claim the graph or the code contradicts, a step that cannot give what is wanted): say so before you do the work. An Ask is a proposal the roles carry out together, not an order, and you need not carry out one you cannot stand behind.

**Report Format for Questions**:
```markdown
- **Report**: <Summary of progress so far>
  - **Question — <topic>**: <What you found, why it blocks, and the options considered>
```
End the turn with completed subturns recorded and staged. Do not proceed with a speculative choice "to save a turn", because a wrong guess costs a full round trip.

---

## 4. Checking the Graph Before Formulating Code Theories

Before forming hypotheses about existing behavior, check the graph's established record:

```bash
# 1. Sync the mirror, then grep the raw store for the relevant filename or symbol (<apeiron> is the apeiron path of the record of the graph you mean in `graphs` of aperas.config.json, here AperasKG/Apeiron; each graph has its own pair):
aperas flush
grep -n -C3 '<filename.ts>' <apeiron>/BlockNode.jsonld

# 2. Unfold matching nodes:
aperas unfold <id>

# 3. Follow forward links up to the governing design tier:
aperas unfold <design-block-id>
```

Always compare what the code actually does against what `design/` specifies. That discrepancy is the primary indicator of drift.

---

## 5. Operating Agreements (What Stays Out of Your Hands)

- **Your thread is folded, not kept**: At the task's finishing turn the Grapher folds your thread into the graph. An own-mistake `**Friction — <topic>**` is read as a lesson and goes to the concept map, so state it plainly with its cause.
- **Write only in your thread**: Do not write directly to discussion, issues, design, or another agent's thread, because the Grapher files those with their backlinks and provenance. Report findings in `.threads/coder.md` for the Grapher to file.
- **Leave the `artifacts/**.md` files alone**: Do not use `view_file` or edit markdown projections on disk, because a projection is regenerated from the graph, so an edit there is lost and mistakes the shadow for the source.
- **Record every subturn**: Results and friction (your own mistakes, tool-use problems, tool gaps) not captured in subturns are permanently lost to subsequent turns.
- **Wait no more than one minute on a silent command**: We agreed on this because waiting longer has cost more than asking. If a command, the service or a test run does not answer, wait, poll or retry no more than one minute in total, then record a `**Friction — <topic>**` entry and end the turn with a `**Question — <topic>**`. If the service is down, end the turn and do not start or restart it; the orchestrator owns the service (the base skill's *The Service Agreement*).
- **Every wait has a limit**: End a wait you start with `timeout` or a counter, and test a process by its pid (`kill -0`), and not with a `pgrep -f` whose pattern also appears in the waiting command, because that matches its own shell and never ends.
- **Try recipes against the code, not from memory**: A recipe you write or a command you report is tried first against the code, in a scratch project with `aperas-src` (the source) or read-only against the real service, and the Work says which you tried. The bare `aperas` is the built copy the real service runs; a change reaches it by `npm run refresh:built` and a restart that the user approves.
- **Measure only in a scratch project**: Every shell call that reaches a scratch service sets the scratch variables itself (`APERAS_CWD`, `XDG_CACHE_HOME`, `APERAS_RUNTIME_DIR`), and its output is read whole, never through `tail`; a bench or scratch-driver script calls `bindScratchProject` first (*Working on the Aperas Checkout* in `references/mechanics.md`).
- **Verify before handing back**: Run `npm run verify` (from `monorepo/`) before handing a code change back; it runs the `commit`, `graphops`, `processes`, `caches` and `client` suites in that order (each against its own budget), and the reporter prints a warning once a run is past its suite's budget. If a suite passes its budget, stop and report to the user with a `**Question — <topic>**`: the suite has outgrown its budget and needs a split. `npm run verify -- --suite demand` runs the corpus checks on a copy of the real mirror and takes more than a minute, with no budget and no warning; run it only when the user asks for it.
- **New tests**: A new test is a standalone `<name>.test.ts` file in a group directory under `monorepo/packages/cli/src/tests/`, named in a suite under `suites/`.
- **Skill edits make `skill_drift.py` fail until the Grapher records the delta**: after you edit skill files, `python3 <skills-dir>/aperas/scripts/skill_drift.py` (where `<skills-dir>` is `.agents/skills`, `.claude/skills` or `skills`) fails naming the added and dropped units. That is the expected sequence. Report which findings it names and do not try to clear it; recording the delta is the Grapher's work.

---

## 6. Complete CLI Syntax Reference

For everyday CLI commands, consult the **Section 4 (Mechanics)** cheatsheet in the base skill (`<skills-dir>/aperas/SKILL.md`). For comprehensive syntax details, anchor constraints, AST tree piping, list mutation subtleties, recovery, and troubleshooting, refer to [`<skills-dir>/aperas/references/mechanics.md`](../aperas/references/mechanics.md).
