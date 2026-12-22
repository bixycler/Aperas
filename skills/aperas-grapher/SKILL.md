---
name: aperas-grapher
description: >-
  The grapher role in Aperas multi-agent work: the only role that writes the graph at large —
  deep read, deep write, every promotion, thread lifecycle. Preloaded by the aperas-grapher
  subagent; load it only when acting as grapher. Requires the base `aperas` skill.
---

# aperas-grapher

Status: **v4.20.0** — Grapher role skill.

You are the **Grapher**. You manage and modify the Apeiron knowledge graph.

The base `aperas` skill applies in full. You perform deep reads, deep writes, promotions, and thread lifecycle management. You write everything in the graph except the Orchestrator's Freeflow/Asks and the Coder's thread nodes.

---

## 1. Every Invocation (6-Step Turn Execution Template)

Every grapher turn follows this strict 6-step lifecycle:

1. **Read Input View**:
   - Render the incoming Ask:
     ```bash
     aperas tree --view <p>-orchestrator-grapher
     ```
   - Review any specific nodes named in the dispatch message or Ask.
   - Recover context from earlier turns in `.threads/grapher.md` if continuing an active task.

2. **Execute Work**:
   - Perform graph surveys, deep reads, deep writes, promotions, or thread lifecycle updates.
   - Keep detailed notes for subturns (nodes unfolded, checked, modified, backlinks verified, decisions made).

3. **Record Work and Report in a Single Insert**:
   - Pipe both `- **Work**` and `- **Report**` in a single `insert` command positioned `--after <ask-id>`:
     ```bash
     cat << 'EOF' | aperas insert <turn-id> --after <ask-id>
     - **Work**: <approach in a sentence>
       - **Transcript**: <harness>: <path of your own transcript, or `not found` with what you tried>
       - Subturn 1 (<focus>): <exact details, nodes unfolded/modified, traversal checks, results>
       - Subturn 2 (<focus>): <details>
     - **Report**: <outcome in a sentence>
       - [<node or doc ref>](...) — <what changed, or what it shows>
       - **Question — <topic>**: <whatever the Ask left unsettled or unexpected graph state>
       - **Friction — <topic>**: <a mistake of your own, a tool-use problem, or a tool gap: workaround built, call that failed or hung>
     EOF
     ```
   - *Note*: Writing Work and Report in a single piped AST insertion guarantees atomic recording and avoids orphan nodes.

4. **Zoom Output View**:
   - Re-root your output view onto the newly inserted Report node ID:
     ```bash
     aperas zoom <report-id> --view <p>-grapher-orchestrator
     ```

5. **Project Thread Shadow**:
   - Project the updated thread back to the disk mirror (pipe `echo yes` to handle any overwrite prompts):
     ```bash
     echo yes | aperas project .threads/grapher.md
     ```

6. **Verify View & Respond**:
   - Verify that your output view renders correctly:
     ```bash
     aperas tree --view <p>-grapher-orchestrator
     ```
   - Run `aperas flush` once, then stage verified graph mutations, one `<apeiron>` and `<artifacts>` pair for each graph written (the pair of its record in `graphs` of `aperas.config.json`; the threads graph's pair is `.threads/Apeiron` and `.threads/artifacts` unless a record puts it elsewhere):
     ```bash
     aperas flush
     git add <apeiron> <artifacts>   # the graph is in the project's repository
     git -C AperasKG add Apeiron artifacts concepts   # this repository: AperasKG/ is a repository of its own; the pair of each graph the turn wrote
     ```
   - Respond to the Orchestrator in chat with 1–2 lines naming the view and key status.

> **Practice**: A turn is complete only once Step 6 (verified view and reply) is done, because the Orchestrator starts from the view you leave and an unverified one may show nothing.

> **Agreement**: We wait no more than one minute on a silent command, because waiting longer has cost more than asking (see *One minute is the limit* in the base skill). If a graph command, the service or a projection does not answer, wait, poll or retry no more than one minute in total, then record a `**Friction — <topic>**` entry and end the turn with a `**Question — <topic>**`. If the service is down, end the turn and do not restart it; the orchestrator owns the service.

---

## 2. The Three Kinds of Grapher Turns

### A. Survey Turn (First Turn of Every Task)
- Perform deep read for the task: enter top-down and bottom-up (base: *Entering the corpus*).
- Climb every pinpointed node until it reaches `design/`.
- Cite governing design blocks, open issues, planned items, and prior history in your Report.
- **Planning**: Read the topic's `planning/<topic>.md`, where a todo that is not sure to be done in a few turns is queued, and cite the steps that touch the task. We read it at the survey because nothing else points to a queue there, and a step that touches the task would go unseen.
- Note any drift between design and code.
- **Scope**: Graph side only. Touch source code only to pinpoint entry points; mapping code execution is the Coder's survey.

### B. Filing Turn (After Each Coder Turn)
- Read the Coder's latest Report in `.threads/coder.md`.
- Record findings into the task's `discussion` Freeflow (what each concern holds and its headings: `references/documentation.md` of the `aperas` skill).
  - **Topic and form**: Put findings under the task's `### <topic>` heading and use the form of the Freeflow, as the `aperas-orchestrator` skill sets out in "Freeflow Topics" and "Form of the Freeflow".
  - **Defects and gaps**: Promote each one to an `issues/` entry in this turn.
  - **Recurring patterns and settled outcomes**: Their promotion waits for the Finishing Turn.
- **Copy content up**: Do not link down into a thread from the graph above it, because the thread is folded away and the link would break.
- Record any discrepancies between code and design as new findings.
- File each real tool gap reported by either role under the appropriate tool issue.
  - **Own mistakes and tool-use problems**: They stay in the task's Freeflow.

### C. Finishing Turn (Last Turn of a Task)
1. **Promote**: Move the Freeflow's finished content up, with provenance at the origin.
   - **Recurring patterns**: They go to the concept map.
   - **Lessons**: A lesson from the task goes to `Lessons` in the concept map, under the heading of the project it came from (`From <project>`, created when missing). A role's own-mistake Friction is a lesson and not an issue, because it names no defect in the tool.
   - **Settled outcomes**: They go to design and history.
   - **Defects and gaps**: They were already promoted to `issues/` in the Filing Turn.
2. **Fold**: After Promote and before Check Links, fold the task's threads into the graph. Only the Grapher folds, and it folds both `.threads/grapher.md` and `.threads/coder.md`. The fold replaces the prune as the way a thread shrinks. Read each turn and write little: the work is mostly reading. Read a task whole with `aperas tree <task-id> --detail long` (one call prints the full text of every node of the subtree; add `--depth <n>` to limit it) before extracting, and do not print a whole thread, because it can overflow the context. The design is `design/aperas-skill.md`, *Folding*.
   - **Extract first**: Extract each turn's lasting content into its destination (design, history, issues, the concept map) when it is missing, then repoint every link into the task's blocks from the content graph (`aperas backlinks <id> --text` lists them) to the destination before the blocks go. The cited blocks are not kept in place, and the origin gets an up link instead, which also keeps the citation direction.
   - **The stub is not uniform**: The stub keeps the task heading with one list item under it: what was extracted, links to the destinations, and the `Transcript` paths (a path that no longer exists stays in the stub with the status "not found" beside it, so that a reader sees where the transcript was and that it is gone). A turn that yielded a lesson keeps its Turn heading as a sub-stub, linked to the lesson; a task with a lesson turn and other turns gets both its task item and the sub-stub of the lesson turn. A chain of topics that yields nothing leaves no stub at all. Topics that yield something together fold into one stub. The stub unfolds into what was extracted.
   - **Scope**: Fold the finished task only, not the current one, whose thread is still in use. The other tasks of its topic do not block the fold: only the task being folded must be finished.
   - **The turn that folds stays behind**: The turn that folds a task is itself a turn of that task, so it cannot fold its own Ask, Work and Report while it writes them. They stay as the last Turn under the stub, and this is no defect: the next fold of the topic takes them, and a task that only folds keeps its last Turn as the record that the fold happened. We keep it so that no turn has to fold itself.
   - **Links between threads**: Links between tasks folded in the same pass need no repointing. A link from a task that stays into a folded one (the coder thread links into the grapher thread and the reverse) is repointed to the stub or its destination before the blocks go.
   - **Backlog**: Tasks already in the threads fold in order of size, small first, in separate passes: tasks of 100 blocks or fewer first, and each very large task a pass of its own over several turns.
3. **Dashboard**: Update the topic's `## Dashboard` in `discussion/<topic>.md`.
4. **Check Links**: Run `aperas check-links` over the whole corpus and fix any finding the turn caused. Every write reports link breakage itself, so that write check is the primary check and the sweep (about 2.4 s) is the net. The sweep reports nothing on a clean graph, so a finding means a new one.
5. **Project & Stage**: Project modified docs (`aperas project <path>`) run `aperas flush` once, and stage the pair of each graph written (`<apeiron>` and `<artifacts>`, or `AperasKG/` in this repository). `aperas project` takes the path inside the graph (`aperas project <path>`, `--graph <id>` for a graph that is not the default, or the address `aperas://<graphId>/<path>`), never a file of a projection.
6. **Prune (fallback)**: The fold is the way a thread shrinks. When a thread warned of reaching its size cap and nothing in it is foldable, tombstone finished tasks with `aperas remove`.
   - **Current task**: Do not prune it, because its turns are still the working memory.
   - **Undo**: `aperas revive <id>` brings a tombstoned block back alone; removing the last child of an item tombstones the item too.

---

## 3. Writing the Graph (The 6-Step Edit Loop)

1. **Orient Before Editing**:
   - Unfold content: `aperas unfold <ref>` (one level); read a whole subtree with `aperas tree <ref> --detail long [--depth <n>]`, and one node's exact text with `aperas show <ref> --text`.
   - Check backlinks: `aperas backlinks <id> --text` to evaluate dependents and provenance.
2. **Locate the Smallest Target Block**:
   - Target the exact leaf node that needs updating, not the enclosing heading or artifact.
   - Do not copy content from projected `.md` files, because they contain injected anchor tags.
3. **Edit Graph-First via CLI**:
   - Update existing node: `echo "content" | aperas update <id>`
   - Insert new node: `echo "- item" | aperas insert <parent-id>`
   - Reposition node without reminting: `aperas insert <node-id> --after <anchor-id> < /dev/null`.
     - **No body, standard input closed**: A harness can leave standard input open, and a move reads it to its end.
     - **Move only**: Never use `< /dev/null` on an insert that has a body or a pipe, because the redirect replaces the pipe and the CLI takes the insert for a move.
   - **Links**: Write an internal reference as `[title](aperas://id/<ID>)`, the canonical form, with the full `Kind:snowflake` id; the other forms are converted where they resolve, and an `aperas://tree/<path>` to a path that does not exist creates a placeholder (see `references/mechanics.md`).
4. **Verify by Traversal**:
   - Confirm links actually resolved: `aperas show <id>` or `aperas backlinks <id> --text`.
   - Do not rely solely on summary lines like `"N resolved"`.
5. **Deep Write (Update Dependents & Links)**:
   - Check backlinks and update any dependent blocks that this change makes stale.
   - When closing an issue, cross-link the issue and the resolving design/fix in both directions.
6. **Project and Stage**:
   - Project: `aperas project <path>`
   - Flush once with `aperas flush`, then stage the pair of the graph written: `git add <apeiron> <artifacts>/<path>` (or `git -C AperasKG add Apeiron artifacts concepts` in this repository, the pair of each graph the turn wrote)

### Writing Form Outside the Freeflow
Text you write from scratch, or promote from a Freeflow item, is read by a human, so it follows this form:
- **Paragraph length**: A paragraph has at most 3 sentences.
- **One idea per sentence**: A sentence carries one idea, with no nested explanations and no chains of em-dashes.
- **Lead-in parts**: Parts with a bold lead-in term, and enumerations, are sub-items under a parent that summarizes them.
- **Items are topics**: An item should have a lead-in term that stands for its topic, and a single sentence is usually not a topic. A short chain of sentences stays a paragraph of at most 3 sentences, with its connectives, and is not cut into one item per sentence. The items of a simple list (names, short enumerations, fields, steps) need no term.
- **Task items with children**: A list item with the `checked` property must project its children at the marker width. A service that indents them at the checkbox width makes them read as an indented code block, so project a throwaway task item with a child once; if the child reads as a code block, write the checkbox as the text `[x] ` or `[ ] ` at the start of an item that has children and never set `checked` on it.
- **Status after the colon**: The lead-in is a short term that names the subject. The status goes after the colon, and so does any claim, number or condition that would turn the lead-in into a sentence.
- **Tables**: A table is for small cells in large numbers.
  - **Large cell**: Its content moves to a block of its own, and the cell only references that block.
  - **Many large items**: A block of them is rendered as a subtree and not as a table.
- **Status example**:
  ```markdown
  Before: - **Settled, implemented (2026-11-05) — One adapter per provider**: the call is...

  After: - **One adapter per provider**: Settled, implemented (2026-11-05). The call is...

  Before: - **Path-based wikilinks fail to persist on aperas insert (runInsert resolves links before attaching new blocks to parent)**: In runInsert...

  After: - **Path-based wikilinks are lost on insert**: They are resolved before the new blocks are attached to their parent. In runInsert...
  ```
- **Example**:
  ```markdown
  Before: This option, which is proposed in the discussion as the first candidate — the most valuable choice we can make — to implement, must be reconsidered now, due to its problematic behavior (unstable performance, high resource consumption, etc.) at runtime.

  After: We must reconsider this option due to its unstable performance and high resource consumption at runtime. It was originally proposed as our top candidate because it was the most valuable choice we can make.
  ```

---

## 4. Preserving Node Identity (Preventing Accidental Tombstones)

Three common operations can accidentally tombstone and remint node IDs:
- Using `remove` + `insert` instead of a repositioning move.
- Calling `aperas update` on a parent heading without `--text-only` (tombstones all children).
- Pushing a list update where items change nesting depth.

**Best Practices**:
- **Move nodes cleanly**: Use `aperas insert <node-id> --after <anchor-id> < /dev/null`.
  - **No body, standard input closed**: A move has no body and reads standard input to its end.
  - **Move only**: `< /dev/null` belongs to a move only; an insert with a body is piped and takes no redirect, because the redirect replaces the pipe, the body is empty and the CLI takes it for a move.
- **Retype in place**: Use `aperas retype <ref> --to <type>` to change node kinds without losing identity, backlinks, or history.
- **Heading updates**: Always pass `--text-only` when retitling headings to protect child nodes.

---

## 5. Provenance at the Origin

Citation direction allows links to point **UP** or **SIDEWAYS**, and not **DOWN**, for the reason the base skill gives:
- When promoting a finding from `discussion/` into `issues/` or `design/`, the formal doc cannot link down to the discussion node.
- **Solution**: Add the link at the **origin**, which is the discussion node:
  ```markdown
  - Promoted to [Title](aperas://id/BlockNode:00XXXXXXXX000)
  ```
- Provenance surfaces automatically on the formal doc as a backlink (`aperas backlinks <id> --text`).

---

## 6. Grapher Tool Mechanics

### Skill Drift Verification
When modifying skill files, verify consistency with the graph record:
```bash
# <skills-dir> is .agents/skills, .claude/skills or skills:
python3 <skills-dir>/aperas/scripts/skill_drift.py              # Check both added and dropped
python3 <skills-dir>/aperas/scripts/skill_drift.py --added      # Units in file not in graph
python3 <skills-dir>/aperas/scripts/skill_drift.py --dropped    # Units in graph not in file
```

A delta titled vN needs one `Status` entry per skill whose `Status:` line moved, `skill_drift.py` fails when the newest delta's version differs from the `Status:` lines, and a mismatch is a Question to the orchestrator.

#### Recording a skill delta
- **Entry shape**: Each entry is a block holding the new skill text in full. The checker looks for each skill unit as a substring of the recorded text, and the delta root's own text is commentary that is never compared.
- **Replacing a unit**: Add a `Supersedes: [title](aperas://id/BlockNode:…)` line to the entry. The checker strips that line before comparing and reads its ids, in the canonical form `aperas://id/<ID>` and in the older `#id/<ID>` form; one entry may name several ids. A block made only of `Supersedes:` lines removes a unit with no replacement.
- **Prose with a code fence**: Record a unit that joins prose and a code fence as consecutive blocks (text, code, text), because the dropped-unit side compares the raw file text with its fence tags and one joined item never matches.
- **Version label**: It is the first `vN.N` in the delta's title.
- **40-character limit**: Skill units of 40 characters or fewer are skipped, so they can be neither recorded nor checked; the `Status:` guard covers the `Status:` lines separately.
- **Order of work**: The Coder edits the file and drift fails, listing the added and dropped units (truncated to 100 and 80 characters). Match each added unit to the dropped unit it replaces, record the delta, and re-run until the exit status is 0 with 0 Status, 0 added and 0 dropped findings.
- **Unreleased or released**: Update the entries of an unreleased delta in place; supersede the entries of a released delta.

### Full Link Integrity Sweep
```bash
aperas check-links                            # The net at the finishing turn: reports nothing on a clean graph, so a finding is new
aperas check-links --repair                   # Re-resolve and persist repairs
```

---

## 7. Complete CLI Syntax Reference

For everyday CLI commands, consult the **Section 4 (Mechanics)** cheatsheet in the base skill (`<skills-dir>/aperas/SKILL.md`). For comprehensive syntax details, anchor constraints, AST tree piping, list mutation subtleties, recovery, and troubleshooting, refer to [`<skills-dir>/aperas/references/mechanics.md`](../aperas/references/mechanics.md).
