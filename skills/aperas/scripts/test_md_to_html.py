#!/usr/bin/env python3
"""Tests of md_to_html.py: `python3 skills/aperas/scripts/test_md_to_html.py`."""

import importlib.util
import re
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().with_name("md_to_html.py")
spec = importlib.util.spec_from_file_location("md_to_html_under_test", SCRIPT)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


class Pages(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def md(self, name: str, text: str) -> str:
        p = self.dir / name
        p.write_text(text)
        return str(p)

    def test_doctype_and_meta(self):
        page = mod.build("T", "One. Two.", [self.md("a.md", "# A\n")])
        self.assertTrue(page.startswith("<!DOCTYPE html>"))
        self.assertIn('<html lang="en">', page)
        self.assertIn('<meta name="claude:search" content="One. Two.">', page)
        self.assertIn("<title>T</title>", page)

    def test_search_fallback_and_limit(self):
        page = mod.build("My title", None, [self.md("a.md", "x\n")])
        self.assertIn("My title", re.search(r'claude:search" content="([^"]*)"', page).group(1))
        with self.assertRaises(SystemExit):
            mod.build("T", "x" * 601, [self.md("a.md", "x\n")])
        content = re.search(r'claude:search" content="([^"]*)"', mod.build("T", "x" * 600, [self.md("b.md", "x\n")])).group(1)
        self.assertLess(len(content), 601)

    def test_table_wrapped(self):
        page = mod.build("T", None, [self.md("a.md", "| a | b |\n|---|---|\n| 1 | 2 |\n")])
        self.assertIn('<div class="wide"><table>', page)
        self.assertIn("</table></div>", page)

    def test_two_files_two_sections(self):
        page = mod.build("T", None, [self.md("a.md", "A\n"), self.md("b.md", "B\n")])
        self.assertEqual(page.count("<section"), 2)
        self.assertIn('<p class="file">b.md</p>', page)

    def test_single_file_has_no_file_heading(self):
        self.assertNotIn('class="file">', mod.build("T", None, [self.md("a.md", "A\n")]))

    def test_fonts_only_from_allowed_hosts(self):
        hosts = set(re.findall(r"https://([^/\"')]+)", mod.build("T", None, [self.md("a.md", "A\n")])))
        self.assertLessEqual(hosts, {"fonts.googleapis.com", "fonts.gstatic.com", "cdnjs.cloudflare.com"})


if __name__ == "__main__":
    unittest.main()
