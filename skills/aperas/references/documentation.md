# Documentation shape

Status: **v4.16.0** — Reference for how a project's documents are laid out: the concerns, the gradient between them, the Freeflow, the thread of a task, and a suggested start for a new project. Read it when you write a first document, file something, or are unsure where a statement belongs.

A document here is a node reference in the graph, not a file on disk (see *An address is not a path on disk* in the base skill). The sections below say what each document holds; the markdown under `artifacts/` is only its projection.

---

## 1. The concerns

Each topic has one document per concern, kept at `<concern>/<topic>.md` in the graph, and a topic spans its documents by links. Every document has one `#` title and its fixed sections as `##` headings.

- **design**: The normative current shape, never the reasoning behind it.
  - `## Context`: a factual index with one link and a brief, non-argumentative summary for each discussion, issues, planning and history document of the topic.
  - `## Architecture` and `## Topology`: what the thing is and how its parts relate.
  - Further `##` sections as the topic needs them (for example `## Configuration` or `## Workflows`).
- **issues**: Actionable entries.
  - `## Open Issues`, `## Pending Tasks` and `## Resolved`.
  - An entry is a list item with a bold lead-in and the sub-items `Symptom`, `Wanted`, `Closing condition` and `Source`.
  - A resolved entry gains a `Fix` sub-item that links up to the history entry recording the fix.
- **planning**: Steps to implement.
  - `## Implementation Plan`, `## Task Breakdown` and `## Verification Plan`.
- **history**: Facts in time or state.
  - `## Current Status` and `## Milestones`; a milestone is a list item with a bold lead-in.
- **discussion**: Reasoning, rejected ideas, motivation, and the workspace of the topic. Its fixed slots, in this order:
  - `## Dashboard`: a control panel of links to the formal blocks the topic uses.
  - `## Open Questions`: what is unsettled.
  - `## Settled`: what was decided; an item moves here from Open Questions by a move (`aperas insert <parent> --after <sibling>` with no body), never by removing and inserting, so its links and identity survive.
  - `## Freeflow`: the dated record of exchanges (section 3).
  - A fourth slot, `## Checkpoints`, is named by the design of Aperas but not yet defined; do not rely on it.
- **concepts**: One map for the whole project, `concepts.md`, with `# Concepts` and a `## Lessons` heading under it, each lesson or recurring pattern a lead-in item. Recurring patterns and lessons are filed here. A project names its own sub-sections under `## Lessons`; the Aperas repository uses one called `From Aperas`, which is its own and not a convention to copy.
- **archive**: A place for superseded documents that are kept and not deleted. It is not yet defined by the design, so treat it as a convention to settle in your project, not a rule.
- **threads**: The working memory of the agents, in the project's threads graph (Git-ignored). The least mature tier (section 4).

A topic is held together by links: the discussion Dashboard links to the design, issues, planning and history blocks the topic uses, and the design `## Context` links back to the other four documents. A decision crystallizes by `aperas update` into the design, planning and history documents.

## 2. The gradient

Order from most to least abstract:

```
design
  ↑
issues / planning / history
  ↑
concepts
  ↑
discussion
  ↑
threads
```

A citation goes up or sideways, never down.

### Why the direction is upward

A node carries a pointer to its parent and no list of its children. A design block that cited the discussions it came from would grow an unbounded, discretionary list of links that nobody can keep complete. The test is cardinality: a link is allowed down only when it is a single pointer without which the block would be incomplete (a design's `## Context` section, or a milestone that names one snapshot). Nothing ranks below threads, so nothing above cites into one; a thread is folded away at the end of its task (section 4) and a design that pointed into it would dangle.

The origin therefore carries the link, and the document above is reached by a backlink. `aperas backlinks <id> --text` shows what rests on a block.

### A worked chain

The names below are generic; read each step as a link written in the node on the left, pointing at the node on the right.

1. A task's **Ask** in `.threads/grapher.md` cites the Freeflow decision `discussion/<topic>.md` > `## Freeflow` > "the user's go". Thread to discussion, up.
2. A Settled item "graph discovery by a config file" carries a sub-item `Promoted to Configuration` linking to the design block. Discussion to design, up, written at the origin and not in the design.
3. The design block `design/<topic>.md` > `## Configuration` cites no discussion. Its backlinks (history entries, the plan, other design blocks) are the links up that point at it.
4. A resolved issue `issues/<topic>.md` > `## Resolved` > "Missing bootstrap" has a `Fix` sub-item linking to the history milestone `history/<topic>.md` > "bootstrap command added", and that milestone links to the design block. Issues to history to design, each step up or sideways.

A link down would be the design block citing the Settled item or the Freeflow entry. It would list in the design every discussion that touched it, and folding the thread would leave a dangling child. An issue whose `Source` is a Freeflow entry names it in words and carries no link for the same reason.

## 3. Freeflow and its promotions

The orchestrator records every exchange in `## Freeflow` of the topic's discussion before acting on it, in time order, citing its sources. The Grapher adds the Coder's findings there at each Filing Turn.

### Form

- A list item with a bold lead-in term and a colon, never a bold sentence.
- Every enumeration and every lead-in part is a sub-item under a parent item that summarizes it.
- A long paragraph is allowed, but not a wall of concatenated parts; status goes after the colon.
- A table only for many small cells, with a large cell moved to its own block.
- Entries sit under a `### <topic>` heading directly below `## Freeflow`; older ones go under `### History`.

The `aperas-orchestrator` skill sets out the form with a before-and-after example, and the Grapher uses the same form outside the Freeflow, with paragraphs of at most three sentences.

### What is promoted, by whom, and when

Only the Grapher promotes. Capture raw in the Freeflow before it is understood, confirm it, then promote.

- **Defects and gaps** become `issues/` entries in the Filing Turn that records them.
- **Recurring patterns and lessons** go to `concepts.md` at the finishing turn.
- **Settled outcomes** go to design and history at the finishing turn, and the origin gets its `Promoted to` up link.
- **A Settled item** moves from Open Questions by a move.
- **Batches**: In an active design discussion, update the design document for settled decisions only and in batches, not for each answer or example.

## 4. A task in order, and its fold

A task is a `### <task>` heading under a `## <topic>` heading in both `.threads/grapher.md` and `.threads/coder.md`, with a `#### Turn <n>` under it. Each turn has an **Ask**, a **Work** (a `Transcript` first subturn, then one subturn per batch of tool calls) and a **Report** (links to what changed, `Question — <topic>` and `Friction — <topic>` entries). The full structure and the recipes are in the base skill.

The walk-through, from open to fold:

1. The orchestrator opens the task and writes the first Ask, citing the Freeflow decisions it rests on.
2. The Grapher surveys the graph and reports; the orchestrator reviews the report.
3. The Coder surveys the code and reports; the Grapher files the findings in the Freeflow and promotes defects and gaps to `issues/`.
4. The Coder changes the code and reports; the orchestrator verifies the diff and tests; the Grapher files the result and marks issues resolved. These three repeat as needed.
5. Each hand-off zooms the sender's view onto the Ask or Report: the view carries the graph state and the chat only control.
6. The **finishing turn** (Grapher, last turn of the task), in this order:
   - Promote what lasts: recurring patterns and lessons to `concepts.md`, settled outcomes to design and history.
   - **Fold** the task's two threads: extract the task's lasting content first, repoint every link into the task from the content graph (find them with `aperas backlinks`), then remove the blocks. Leave a stub: the task heading with one item naming what was extracted, links to the destinations and the `Transcript` paths; a turn that yielded a lesson keeps its heading as a sub-stub linked to the lesson, and a chain that yielded nothing leaves no stub. Only the Grapher folds, both threads, the finished task only.
   - Update the topic's `## Dashboard`.
   - Run `aperas check-links`, then project and stage.
   - Prune only as a fallback when a fold is not possible.

A thread has a size cap (200 blocks by default, set by `threadSizeCap` in `aperas.config.json`) and warns on a write past it; the fold is how a thread shrinks.

## 5. A suggested start for a new project

This is a suggestion, not a rule of the design; the design sets no order for a project's first documents.

**What `aperas init` writes** (`aperas init [--name <name>] [--project-id <id>]`, in the project directory):

- `aperas.config.json` with `projectId` (the directory name in lowercase with hyphens, by default), `name`, `graphs`, and hint keys written with a leading `//` (rename one without the `//` to turn it on).
- `Apeiron/`, the empty graph, with `aperas.graph.json` and its `.jsonld` files, and an empty `artifacts/`.
- The threads graph, `.threads/Apeiron/` and `.threads/artifacts/`, with `grapher.md` and `coder.md` each holding one line (`# Grapher thread`, `# Coder thread`).
- A `.gitignore` entry for `.threads/`, `.views/` and `Apeiron/.state/`.
- A `./aperas` wrapper, only where `node_modules/.bin/aperas` exists.

No concern document exists yet. To bring Markdown you already have into the graph, put it under `artifacts/` and run `aperas track` and `aperas ingest`.

**First entries**, in the order the loop makes natural:

1. A `discussion/<topic>.md` for the first topic, with `## Dashboard`, `## Open Questions`, `## Settled` and `## Freeflow`, because the first Ask cites a Freeflow decision.
2. The first `## <topic>` and `### <task>` in the two threads, made by the orchestrator with the recipe in the base skill (*Step 1 Thread Initialization CLI Recipes*).
3. `design/<topic>.md`, `issues/<topic>.md` and `history/<topic>.md` as decisions are settled and defects found, each created when it first has something to hold; `planning/<topic>.md` when a plan is worth keeping across sessions; `concepts.md` when the first lesson recurs.
