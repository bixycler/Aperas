# Aperas CLI Mechanics Reference

Status: **v4.21.0** — On-demand reference manual for advanced graph mutations, AST parsing details, CLI syntax subtleties, and troubleshooting. Consulted by subagents when executing non-trivial graph operations.

---

## Table of Contents

- [Wikilink & Link Syntax](#wikilink--link-syntax)
- [Anchor Placement — The Colon Outside the Bold](#anchor-placement--the-colon-outside-the-bold)
- [Sketching a Structure](#sketching-a-structure)
- [Markdown Subtree AST Parsing & Multi-Node Piping](#markdown-subtree-ast-parsing--multi-node-piping)
- [Moving a Node (`insert` with No Body)](#moving-a-node-insert-with-no-body)
- [Inserting into Lists](#inserting-into-lists)
- [Updating an Existing List Item (`aperas update <item-id>`)](#updating-an-existing-list-item-aperas-update-item-id)
- [Updating a Heading (`--text-only`)](#updating-a-heading---text-only)
- [Making the First Children of a Block That Has None](#making-the-first-children-of-a-block-that-has-none)
- [Changing Block Types (`aperas retype`)](#changing-block-types-aperas-retype)
- [Renaming Artifacts](#renaming-artifacts)
- [Shell Quoting Gotcha](#shell-quoting-gotcha)
- [Service State & Recovery](#service-state--recovery)
- [Working on the Aperas Checkout](#working-on-the-aperas-checkout)
- [Upgrading a Project's Stored Data](#upgrading-a-projects-stored-data)
- [Raw Node State Inspection](#raw-node-state-inspection)
- [`aperas unfold` — Bare vs. `--view`](#aperas-unfold--bare-vs---view)
- [Tombstoned Nodes](#tombstoned-nodes)
- [Full-Text Search via Raw Store](#full-text-search-via-raw-store)
- [Comparing Distant Docs (View as a Lens)](#comparing-distant-docs-view-as-a-lens)
- [Breadcrumbs in `aperas tree`](#breadcrumbs-in-aperas-tree)
- [Link Integrity Sweeps](#link-integrity-sweeps)

---

## Wikilink & Link Syntax
The stored form of every internal reference is `[title](aperas://id/<ID>)`, with `<ID>` the full `Kind:snowflake` id of the target, for example `[the entry](aperas://id/BlockNode:00E5KCY8T8002)` or `[the document](aperas://id/ArtifactNode:00E5KCY580000)`.
- **Write the canonical form**: Put `aperas://id/<ID>` in the text you pipe to `insert` and `update`, and read links in the same form from `show --text`, `tree` and `unfold`. No agent computes a relative path or an anchor.
- **The compatible form is for browsing a projected file**: `aperas project` writes `[title](../folder/file.md#id/BlockNode:<ID>)` into the Markdown on disk from the target's current location, so that a browser can follow it. It is never the form to write or to copy back from a projected file.
- **Other input forms are converted**: `insert`, `update` and `ingest` turn a relative path with an `#id/` fragment, a relative path to a whole document, and `aperas://tree/<path>` into the canonical form where they resolve, and the line `Links: N resolved, M dangling, K changed.` reports it. Do not rely on this: an anchor-only fragment (`file.md#heading`) is kept as written.
- **A path to a node that does not exist is not dangling**: An `aperas://tree/<path>` whose segments do not exist creates a placeholder (holder) node chain at that path and links to it, and a document with a placeholder in its subtree refuses `aperas project`. Use the id of an existing node.
- **A link to an id that names no node is refused**: The whole command is refused (`Refusing to store N link(s) that cannot point anywhere`) and nothing is stored.
- **Verify**: `aperas backlinks <id> --text` on the target shows the link, and every write reports link breakage itself; `aperas check-links` sweeps the stored links against the ids as the net (about 2.4 s, nothing reported on a clean graph, so a finding is new).

---

## Anchor Placement — The Colon Outside the Bold
In list items, the lead-in colon must sit **outside** the bold span:
- `**Term**: text` (CORRECT)
- `**Term:** text` (INCORRECT — rejected by lead-in detector; anchor gets spliced into random text).

---

## Sketching a Structure
Build new headings or subtrees directly in the graph with zero disk-first authoring:
1. Create placeholder node:
   ```bash
   aperas resolve --create-holder <path> --titles "<Heading Title>"
   ```
2. Populate content using `aperas update` and `aperas insert`.

---

## Markdown Subtree AST Parsing & Multi-Node Piping
Markdown piped into `aperas insert <parent-id> [--after <anchor-id>]` parses into an AST and inserts the entire subtree:
- **Multi-node piping**: You can pipe multiple top-level list items or paragraphs in a single command (e.g. piping `- **Work**: ...` and `- **Report**: ...` together). All piped root items are inserted as direct children under `<parent-id>`.
- **Hierarchical nesting**: Nested sub-bullets beneath piped items parse into child BlockNodes cleanly attached to their parent items.
- **Anchor positioning**: The `--after <anchor-id>` flag positions the inserted batch directly after the specified anchor child (e.g. inserting Work and Report after the turn's `**Ask**` node).
- **Anchor constraint**: The anchor node must be a **direct child** of `<parent-id>`, not a descendant. Check tree structure first via `aperas tree` or `aperas show <parent-id>`. A refused insert (an anchor that is not a child, a link that points nowhere) leaves nothing behind: no node is created and the tree is as it was.

---

## Moving a Node (`insert` with No Body)
`aperas insert <node-id> --after <anchor-id>` (or `--before <anchor-id>`) with no body moves the existing node next to the anchor, keeping its ID, backlinks and history; the anchor's parent becomes the node's new parent:
```bash
aperas insert <node-id> --after <anchor-id> < /dev/null
```
- **Close standard input**: A move reads standard input to its end before acting, and a harness can leave standard input open, so a move without `< /dev/null` can wait on it indefinitely.
- **`< /dev/null` is for a move only**: Never put it on an insert that has a body or a pipe. The redirect replaces the pipe, the body is empty and the CLI takes the insert for a move, so the content is never inserted:
  ```bash
  # WRONG: the redirect replaces the pipe; this is a move of <id>, and the file's content is lost
  cat file | aperas insert <id> </dev/null

  # RIGHT: an insert with a body takes the pipe and no redirect
  cat file | aperas insert <id>
  ```

---

## Inserting into Lists

- **Unordered Lists**:
  - Pipe bare text **with its bullet marker**:
    ```bash
    echo "- new item" | aperas insert <parent-id> --after <sibling-id>
    ```
  - **Never pipe plain text without a bullet**: it parses as a paragraph, breaking the list run.

- **Ordered Lists**:
  - Appending at the end is safe when the numbering continues (`n. new item`).
  - Inserting in the middle requires renumbering everything after it. Target the **parent heading** (`aperas update <heading-id>`) and pipe the heading line plus the *complete* list verbatim with the new item included.

---

## Updating an Existing List Item (`aperas update <item-id>`)

- **Preserving Children with `--text-only`**:
  ```bash
  echo "updated text" | aperas update <item-id> --text-only
  ```
  `--text-only` updates the item's `.text` (and `.title` if a lead-in exists) while leaving all existing child blocks completely untouched.
  > [!WARNING]
  > **Pipe the item's text alone**: `--text-only` takes the first line as the text and prepends any overflow raw, so a piped list (or any further blocks) as the text makes new children and leaves the item with no text. A tombstoned block comes back with `aperas revive <id> [--after <sibling>]`, which restores that block alone (its tombstoned children stay so).
- **Ordinary text change without `--text-only`**:
  Pipe bare text with **no bullet marker**:
  ```bash
  echo "updated text" | aperas update <item-id>
  ```
  *Note*: Without `--text-only`, this replaces the item's text **and reconciles its children** (tombstoning any unstated child blocks).
- **Checkboxes**:
  - Marker `- [x]` or `- [ ]` sets checkbox state.
  - Bare `- ` with text (marker-less bullet) **removes an existing checkbox entirely**.
- **Ordered List Items**:
  - Use `n.` marker when updating an ordered item (e.g. `echo "1. updated text" | aperas update <item-id>`).
  - Updating an item never changes its position in the list (ordered or unordered, its sequence position is preserved). To reorder or renumber, update the parent heading with the complete list.
- **Deliberately blank text**: A bare `- ` (bullet with nothing after it) clears the item's text while allowing children to be attached.
- **Title Tracking**: The title updates if text has a bold lead-in (`**Term**: ...`). Without one, title falls back to the item's ID.
- **What an update wipes**: Whichever piece you do not restate without `--text-only` is wiped. If you pipe only text with no children and no `--text-only`, existing children are tombstoned. Restate whichever side you are not modifying, or use `--text-only`.

---

## Updating a Heading (`--text-only`)
- Calling `aperas update <heading-id>` without `--text-only` reconciles children against piped input. Piping just `## Title` tombstones all existing child blocks!
- **Always use `--text-only`** when retitling headings:
  ```bash
  echo "## Corrected Heading" | aperas update <heading-id> --text-only
  ```
  `--text-only` updates `.title` and `.text` while leaving child blocks completely untouched.

---

## Making the First Children of a Block That Has None
`aperas update <id> --text-only` is the one call that gives a block with no children its first ones, because `insert` needs a sibling to anchor on and an empty block has none. It is the overflow that the warning under *Updating an Existing List Item* names, used on purpose.
- **The call**: The first line is the block's own text, written as it should stand (for a heading, its `## ` line, whose title this call also changes if the line differs from the old one; for a list item, its text with its lead-in), and every line after it is the subtree to create, piped in the same call. The call replaces the block's text with what the first line gives, so a block that has a body (see *A heading with a body*) must be given the body in the piped text, or the body is lost:
  ```bash
  cat << 'EOF' | aperas update <block-id> --text-only
  ## Empty
  - child one
    - a sub-item
  - child two
  ### A sub-heading
  - item under it
  EOF
  ```
  The block keeps its id, and the new blocks come in the nesting written, with new ids that stay the same across a flush and a restart of the service.
- **The whole subtree goes in one call**: A list with sub-items and a heading of a deeper level both arrive as written.
- **A heading with a body**: The paragraph that stands directly under a heading is the heading's own text and not a child block (`show --text` of the heading prints it, and `tree` shows it after the title). The call replaces that text, so a heading line alone as the first line removes the body, with or without children after it. To keep the body, pipe the heading line, then the body paragraph, then the children (a blank line between the heading line and the paragraph is optional, and so is one before the children); the paragraph becomes the text again and the lines after it become the children:
  ```bash
  cat << 'EOF' | aperas update <heading-id> --text-only
  ## Heading

  the body paragraph, as it should stand
  - child one
  - child two
  EOF
  ```
  Put the body on the heading line itself (`## Heading body`) and the title becomes `Heading body` and the body is lost. A second body paragraph becomes a child block, and a list after it nests under that paragraph. A list item whose text has two lines behaves the same way: with its first line alone the second line is lost, and with both lines (the second indented) as the first lines of the piped text it is kept.
- **Once, for a block with no child blocks**: The call does not look at the children the block has, so a repeat on a block that now has them makes a second copy of the subtree in front of the old children, and nothing is reconciled. To add to a block that has children, use `insert` with `--after` or `--before` a child, and a new child serves as an anchor for a move as well:
  ```bash
  echo "- another" | aperas insert <block-id> --after <existing-child-id>
  aperas insert <other-block-id> --after <existing-child-id> < /dev/null    # a move
  ```
- **How it differs from the warning**: The warning is about piping a list as the text of a block that should keep its text: the first line is then the list's first item, the block loses its text and the rest become children. Here the first line is the block's own text, so the block keeps it and the rest become the children it did not have.

---

## Changing Block Types (`aperas retype`)
Convert a block's type in place while preserving ID, links, parent, and position:
```bash
aperas retype <ref> --to <type>   # h1..h6, paragraph, listItem, code, blockquote, table
```
- Heading → non-heading folds title into text as `**Title**: <body>`.
- Non-heading → heading cuts lead-in term back into the heading line.

---

## Renaming Artifacts
- **Single Artifact**:
  ```bash
  git mv old.md new.md
  aperas ingest <new-path> --track
  ```
  Rename detection matches by abstract-text equality against tracked nodes whose old path vanished.
- **Cross-Referencing Docs**: Complete all internal content/heading/path updates first while files remain at old names; verify with `check-links`, then execute `git mv`.

---

## Shell Quoting Gotcha
A piped `echo "..."` silently drops nested double quotes in bash (`"foo "bar" baz"` becomes `foo bar baz`).
- For content with quotes, write to a temporary file first and pipe via `cat`:
  ```bash
  cat <temp-file>.md | aperas update <id>
  ```

---

## Service State & Recovery
Read the service before touching it; who may start, stop or kill it is agreed in *The Service Agreement* in the base skill.
```bash
aperas --version                  # the version of the CLI; does not touch the service
aperas service status             # one state word and its details; starts, stops and clears nothing
aperas service status --json      # the same as one JSON object on one line
```
- **The state words**: `ready` (exit 0), `starting` (a process lives and its lock says it is starting; exit 1), `busy` (a process lives and does not answer; exit 1), `stopped` (no lock, or a stale lock, which is reported and left in place; exit 3) and `other` (the run directory's service serves another project than this command resolved; exit 1). The lock reads `starting` until the service has loaded the graphs and answers, and `ready` after that.
- **Start**: `aperas service start` binds the service to the project of the caller's directory and is a no-op when one of the same project runs. It refuses, creating nothing, when no config is found or a mirror directory it names does not exist; run `aperas init` first.
- **`--start-anyway`** (`start`, `restart` and `reload`): Without it the service refuses to start when the load did not read the mirror in full (an id carried by more than one document, or a document the engine refused), and its log names the files and ids. With it the service works on the unaffected parts and copies the documents it skipped to a side file next to their file (`<file>.rejected-<stamp>.json`). Use it only as the user decides.
- **Restart**: `aperas service restart` stops and starts the service and re-resolves the project from the caller's directory; it is the way a source-code change or a project switch takes effect, and it is for the user to approve while a service answers.
- **Refused commands leave nothing behind**: A command the engine refuses (a link to nothing, a bad anchor, a no-graph project) writes nothing, so there is nothing to clean up.
- **Flush conflict**: When the disk diverged since the service last read it, a reload stays stuck until `aperas reload --discard` drops the pending local mutation and takes the disk as it is.
- **Never `pkill -f`**: It matches any process whose command line holds the pattern; find the pid with `aperas service status` and check its command line.

---

## Working on the Aperas Checkout
Only in the repository that develops Aperas (the checkout, `monorepo/`); a project that installs Aperas does not have this.
- **Two commands**: The bare `aperas` is a Rust binary (installed at `~/.local/bin/aperas`, a link to `monorepo/.built/current/aperas`) that talks to the service, and the service runs the built copy (with `refresh:built` it is the code the real service runs), and `aperas-src` is the shim of the source, which runs `monorepo/packages/cli/src/aperas.ts` through `tsx` so that every edit is live on the next command. Both keep the caller's directory in `APERAS_CWD`. Use `aperas-src` to try a recipe against the code under change, in a scratch project (`aperas init` in a new directory, with its own `httpPort` and `runtimeDir` turned on in its config, so that its service does not meet the real one).
- **Scratch variables in every call**: Every shell call that reaches a scratch service sets its own `APERAS_CWD` (and `XDG_CACHE_HOME` and `APERAS_RUNTIME_DIR`), because exports do not carry from one call to the next and a call without them reaches the real project; read the output of a scratch run whole, never through `tail`.
- **A bench or scratch-driver script binds itself**: Its first call is `bindScratchProject(<dir>)` from `monorepo/packages/cli/src/tests/support/scratchGuard.ts`, which sets those variables in the process and refuses to run unless the project it resolves is the scratch one, sharing no config, `projectId`, mirror, run directory or port with the checkout's project.
- **The workflow of a change**: Verify with `npm run verify` (the `commit`, `graphops`, `processes`, `caches` and `client` suites, in that order), then `npm run refresh:built` in `monorepo/` to build the change into the built copy, then `aperas service restart`, which the user approves. A refresh whose build or smoke test fails changes nothing, and it never changes the running service, which holds its bundle open.
- **Prefix**: Where the host exports a `LD_LIBRARY_PATH` of its own libraries, a bare `npm` or `node` call fails with an OpenSSL error; run them as `env -u LD_LIBRARY_PATH npm ...`. The bare `aperas` needs no prefix, and the `aperas-src` shim sets it itself.

---

## Upgrading a Project's Stored Data
`aperas migrate` brings the stored data of the project's graphs to stored shape 2 (links in the form `[title](aperas://id/<ID>)`, no stored path, `formerParent` on tombstones, the root of each graph marked) and stamps each mirror.
```bash
aperas migrate                          # a dry run: reports what it would change, changes nothing
aperas migrate --apply --backup <dir>   # writes; <dir> must be empty or new
```
- **Once per project**: A project that is already of shape 2 answers `Nothing to do`.
- **Stop the service first**: `--apply` works offline, and stopping a service that answers is for the user to approve.
- **Back up**: `--backup <dir>` copies the files that change (and each `aperas.graph.json`) under `<dir>/<graph id>/` first, and a write that fails is put back.
- **The layout before the data**: The threads and views graphs and the config of an older project are migrated first by `monorepo/scripts/migrate-project-graphs.py`.

---

## Raw Node State Inspection
Preview commands (`tree`, `unfold`, `backlinks`) display truncated abstracts (`aperas tree <ref> --detail long` prints the full text of a whole subtree). To inspect exact stored state:
```bash
aperas show <ref>          # Full record: props, tombstonedAt, parent, children, links, text
aperas show <ref> --text   # Exact stored text only, undecorated
```
To edit safely: dump `aperas show <ref> --text > edit.txt`, modify what is needed, and `cat edit.txt | aperas update <ref>`.

---

## `aperas tree <ref> --detail long` — Reading a Subtree
`aperas tree <ref> --detail long [--depth <n>]` prints the full text of every node of the subtree under `<ref>` in one call (`--depth n` limits how many levels). It is for reading a whole subtree, where `aperas unfold <ref>` shows one level and `aperas show <ref> --text` one node.
- **`--detail`**: `short` is the default (the abstracts of the other `tree` renders); `long` is the only other value, and any other value is refused.
- **Links**: A link prints as its title and id and is not followed into its target.
- **HTTP API**: The `tree` op takes `detail` as well.
- **Design**: `design/treeview.md`, *Rendering*, "Text of a subtree".

---

## `aperas unfold` — Bare vs. `--view`
- Bare `aperas unfold <ref>`: Read-only peek; does not mutate any view.
- `aperas unfold <ref> --view <name>`: Adds `<ref>` to `<name>`'s `unfolds` set for persistent rendering in `aperas tree --view <name>`.

---

## Tombstoned Nodes
Tombstoned nodes and their subtrees are hidden everywhere by default:
- `aperas tree` and `aperas unfold` omit them unless `--tombstoned` is passed.
- `aperas unfold <tombstoned-id>` errors out without `--tombstoned`.

---

## Full-Text Search via Raw Store
Grep the JSON-LD mirror directly for fast, untruncated content search, where `<apeiron>` is the `apeiron` path of the record of the graph you mean in the `graphs` of `aperas.config.json` (here `AperasKG/Apeiron`; the threads graph's is `.threads/Apeiron` unless a record of the id `threads.<projectId>` puts it elsewhere, and each graph has its own `<apeiron>` and `<artifacts>` pair):
```bash
aperas flush   # the mirror is stale until a flush
grep -n -C3 '<pattern>' <apeiron>/BlockNode.jsonld
```
Matches are candidate IDs. Always inspect live status via `aperas show <id>`.

> [!WARNING]
> `git grep` and `grep -r` skip symlinked directories like `AperasKG -> ../AperasKG`. Always use `grep -R` to follow symlinks, or specify the path directly (e.g. `grep -n -C3 '<pattern>' AperasKG/Apeiron/BlockNode.jsonld` from repo root, or `../AperasKG/Apeiron/BlockNode.jsonld` from `monorepo/`).

---

## Comparing Distant Docs (View as a Lens)
Use `--view` to bring distant parts of the tree together side by side:
```bash
for doc in issues/a.md discussion/b.md design/c.md; do
  aperas unfold "$doc" --view comparison-lens
done
aperas tree --view comparison-lens
```

---

## Breadcrumbs in `aperas tree`
The first line of an `aperas tree` render is a breadcrumb: `aperas://<graphId>/<path>` (here `aperas://kg.aperas.prj/<path>`; the threads graph is `aperas://threads.<projectId>/<path>`).
- Represents the walkable path of the starting apex, directly reusable as a `<ref>`.
- Appears once at the top; child lines are implicitly relative to it.
- When an unfolded link escapes into an external viewcone, an indented breadcrumb marks the jump.

---

## Link Integrity Sweeps
```bash
aperas check-links           # Net sweep for unresolved internal links (grapher's finishing turn; orchestrator only when a claim is doubtful or to confirm a fix on the real service)
aperas check-links --repair  # Re-resolve and persist repairs to store (--fix is the same); a stored link whose target names no node is never changed
```
The sweep compares each stored link with its live block text and checks each id. A clean run prints `Clean pass: 0 link integrity discrepancies found.`; otherwise it prints a warning for each kind of finding and still exits 0, so read the output and not the exit status:
- **A stored link or reference to an id that names no node**: `--repair` leaves it alone.
- **A reference stored in a form other than `aperas://id/<ID>`**: `--repair` leaves it alone; rewrite it with `update`.
- **A placeholder that nothing has replaced**: Promote it or remove it.
- **A link integrity discrepancy**: A link in a block's text that the store does not hold; `--repair` persists it.
