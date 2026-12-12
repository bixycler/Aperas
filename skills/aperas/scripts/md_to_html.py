#!/usr/bin/env python3
"""Render plain markdown files to one complete HTML page for an artifact.

Usage: md_to_html.py --title "Name" [--search "Two to four plain sentences."] --out page.html file1.md [file2.md ...]

Each input file becomes a section of the page, in the order given, headed by its file name
when there are several (unless --no-file-heading is passed). The page is complete: doctype,
`<html lang>`, a head with charset, viewport, title, a `claude:search` meta and the styles, then
the body. Fonts come only from hosts the artifact server allows. Requires markdown-it-py.
"""
import argparse
import html
import pathlib
import sys

from markdown_it import MarkdownIt

SEARCH_LIMIT = 600

HEAD_STYLES = """<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=Space+Grotesk:wght@500;600&family=JetBrains+Mono:wght@400&display=swap">
<style>
/* Layout: one reading column; nested bullets are the main structure (cone: trunk, branches). */
:root {
  --bg: #f6f7f9; --fg: #1c2330; --muted: #5a6577; --rule: #d9dee6;
  --accent: #1f6f78; --code-bg: #e9edf2; --th-bg: #e9edf2;
  --font-body: "Inter", system-ui, sans-serif;
  --font-head: "Space Grotesk", "Inter", system-ui, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, monospace;
}
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {
  --bg: #12171f; --fg: #e3e8ef; --muted: #98a3b5; --rule: #2b3442;
  --accent: #5fc0ca; --code-bg: #1d2530; --th-bg: #1d2530; color-scheme: dark; } }
:root[data-theme="dark"] {
  --bg: #12171f; --fg: #e3e8ef; --muted: #98a3b5; --rule: #2b3442;
  --accent: #5fc0ca; --code-bg: #1d2530; --th-bg: #1d2530; color-scheme: dark; }
body { background: var(--bg); color: var(--fg); font-family: var(--font-body); font-size: 15px; line-height: 1.55;
  padding-block: 24px 64px; padding-left: max(16px, env(safe-area-inset-left, 0px)); padding-right: max(16px, env(safe-area-inset-right, 0px)); }
main { max-width: 820px; margin: 0 auto; min-width: 0; }
section + section { margin-top: 3rem; padding-top: 1rem; border-top: 1px solid var(--rule); }
.file { font-family: var(--font-mono); font-size: .8rem; color: var(--muted); margin: 0 0 .5rem; }
h1, h2, h3 { font-family: var(--font-head); font-weight: 600; line-height: 1.25; text-wrap: balance; }
h1 { font-size: 1.9rem; margin: 0 0 .5rem; }
h2 { font-size: 1.3rem; margin: 2.4rem 0 .6rem; }
h3 { font-size: 1.05rem; margin: 1.6rem 0 .4rem; color: var(--accent); }
p, li { overflow-wrap: anywhere; }
ul, ol { padding-left: 1.3rem; }
li { margin: .25rem 0; }
li > ul, li > ol { border-left: 1px solid var(--rule); margin-top: .3rem; }
code { font-family: var(--font-mono); font-size: .86em; background: var(--code-bg); padding: .08em .35em; border-radius: 4px; }
pre { overflow-x: auto; background: var(--code-bg); padding: .7rem .9rem; border-radius: 6px; }
pre code { background: none; padding: 0; }
a { color: var(--accent); }
strong { font-weight: 600; }
.wide { overflow-x: auto; margin: 1rem 0; border: 1px solid var(--rule); border-radius: 6px; }
table { border-collapse: collapse; font-size: .85rem; min-width: 640px; width: 100%; font-variant-numeric: tabular-nums; }
th, td { padding: .45rem .6rem; border-bottom: 1px solid var(--rule); text-align: left; vertical-align: top; }
th { background: var(--th-bg); font-weight: 600; }
tr:last-child td { border-bottom: 0; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
"""

PAGE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>%TITLE%</title>
<meta name="claude:search" content="%SEARCH%">
<meta name="claude:viewport-fit-sides" content="cover">
%STYLES%
</head>
<body>
<main>
%BODY%
</main>
</body>
</html>
"""

_md = MarkdownIt("commonmark").enable("table")


def render(path: pathlib.Path) -> str:
    body = _md.render(path.read_text())
    return body.replace("<table>", '<div class="wide"><table>').replace("</table>", "</table></div>")


def search_text(title: str, search: str | None) -> str:
    text = " ".join((search or "").split()) or f"A reading page titled {title}, rendered from markdown."
    if len(text) > SEARCH_LIMIT:
        raise SystemExit(f"--search is {len(text)} characters; the limit is {SEARCH_LIMIT}")
    return text


def build(title: str, search: str | None, files: list[str], file_heading: bool = True) -> str:
    sections = []
    for f in files:
        p = pathlib.Path(f)
        head = f'<p class="file">{html.escape(p.name)}</p>' if file_heading and len(files) > 1 else ""
        sections.append(f'<section id="{html.escape(p.stem)}">{head}{render(p)}</section>')
    return (PAGE.replace("%TITLE%", html.escape(title))
            .replace("%SEARCH%", html.escape(search_text(title, search), quote=True))
            .replace("%STYLES%", HEAD_STYLES.strip())
            .replace("%BODY%", "\n".join(sections)))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--title", required=True, help="page <title> (a short name)")
    ap.add_argument("--search", help="claude:search text: two to four plain sentences, under 600 characters")
    ap.add_argument("--out", required=True, help="output .html path")
    ap.add_argument("--no-file-heading", action="store_true")
    ap.add_argument("files", nargs="+")
    args = ap.parse_args()
    out = build(args.title, args.search, args.files, not args.no_file_heading)
    pathlib.Path(args.out).write_text(out)
    print(f"wrote {args.out} ({len(out)} bytes)", file=sys.stderr)


if __name__ == "__main__":
    main()
