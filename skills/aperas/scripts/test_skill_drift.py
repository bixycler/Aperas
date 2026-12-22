#!/usr/bin/env python3
"""Tests of skill_drift.py on a scratch skills tree: `python3 skills/aperas/scripts/test_skill_drift.py`."""

import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().with_name("skill_drift.py")

PARA = "A paragraph long enough to be a unit of its own, since units under forty characters are skipped."


def load(scratch: Path):
    """The script loaded as a module that believes it sits in `scratch/aperas/scripts/`."""
    spec = importlib.util.spec_from_file_location("skill_drift_under_test", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    mod.__file__ = str(scratch / "aperas" / "scripts" / "skill_drift.py")
    return mod


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


class ReferencesAreRead(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        for name in ("aperas", "aperas-coder", "aperas-grapher", "aperas-orchestrator"):
            write(self.root / name / "SKILL.md", f"Status: **v4.9.0** — {name}\n\n## Section\n\n{PARA}\n")
        write(self.root / "aperas" / "references" / "mechanics.md",
              f"Status: **v4.9.0** — reference\n\n## Mechanics\n\n{PARA} Reference only.\n")
        self.mod = load(self.root)

    def tearDown(self):
        self.tmp.cleanup()

    def test_files_include_references(self):
        names = [f.name for f in self.mod.find_skill_files()]
        self.assertEqual(names.count("SKILL.md"), 4)
        self.assertIn("mechanics.md", names)

    def test_unit_of_reference_is_found_and_named(self):
        ref = self.root / "aperas" / "references" / "mechanics.md"
        units = self.mod.file_units(ref)
        self.assertEqual([h for h, _ in units], ["aperas/references/mechanics: Mechanics"])

    def test_status_line_of_reference_is_checked(self):
        skills = self.mod.find_skill_files()
        roots = [("id", "delta: ## v4.9 additions")]
        _, bad = self.mod.status_findings(skills, roots)
        self.assertEqual(bad, [])
        ref = self.root / "aperas" / "references" / "mechanics.md"
        ref.write_text(ref.read_text().replace("v4.9.0", "v4.8.0"))
        _, bad = self.mod.status_findings(skills, roots)
        self.assertEqual(len(bad), 1)
        self.assertIn("aperas/references/mechanics: Status v4.8.0 is behind", bad[0])

    def test_reference_without_status_line_is_a_finding(self):
        ref = self.root / "aperas" / "references" / "mechanics.md"
        ref.write_text("## Mechanics\n\n" + PARA + "\n")
        _, bad = self.mod.status_findings(self.mod.find_skill_files(), [("id", "delta: ## v4.9 additions")])
        self.assertEqual(bad, ["aperas/references/mechanics: no `Status: **vN**` line"])


class DefaultGraph(unittest.TestCase):
    """`graph_dir_from_config` follows the `default` of `aperas.config.json`."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.mod = load(self.root)

    def tearDown(self):
        self.tmp.cleanup()

    def graph(self, name: str, gid: str | None = None) -> dict:
        (self.root / name / "Apeiron").mkdir(parents=True)
        if gid:
            write(self.root / name / "Apeiron" / "aperas.graph.json", json.dumps({"graphId": gid}))
        return {"apeiron": f"{name}/Apeiron", "artifacts": f"{name}/artifacts"}

    def config(self, **fields) -> None:
        write(self.root / "aperas.config.json", json.dumps(fields))

    def test_default_names_the_second_graph(self):
        first, second = self.graph("one", "first.prj"), self.graph("two", "second.prj")
        self.config(graphs=[first, second], default="second.prj")
        self.assertEqual(self.mod.graph_dir_from_config(self.root), (self.root / "two" / "Apeiron").resolve())

    def test_default_names_the_first_graph(self):
        first, second = self.graph("one", "first.prj"), self.graph("two", "second.prj")
        self.config(graphs=[second, first], default="first.prj")
        self.assertEqual(self.mod.graph_dir_from_config(self.root), (self.root / "one" / "Apeiron").resolve())

    def test_one_graph_without_default(self):
        self.config(graphs=[self.graph("one", "first.prj")])
        self.assertEqual(self.mod.graph_dir_from_config(self.root), (self.root / "one" / "Apeiron").resolve())

    def test_graph_without_id_file_is_tree(self):
        self.config(graphs=[self.graph("one")], default="tree")
        self.assertEqual(self.mod.graph_dir_from_config(self.root), (self.root / "one" / "Apeiron").resolve())

    def test_several_graphs_without_default_stops_naming_the_field(self):
        self.config(graphs=[self.graph("one", "first.prj"), self.graph("two", "second.prj")])
        with self.assertRaises(SystemExit) as ctx:
            self.mod.graph_dir_from_config(self.root)
        self.assertIn("`default`", str(ctx.exception))

    def test_default_naming_no_graph_stops(self):
        self.config(graphs=[self.graph("one", "first.prj")], default="other.prj")
        with self.assertRaises(SystemExit) as ctx:
            self.mod.graph_dir_from_config(self.root)
        self.assertIn("other.prj", str(ctx.exception))

    def test_older_graph_form_still_works(self):
        self.config(graph=self.graph("one", "first.prj"))
        self.assertEqual(self.mod.graph_dir_from_config(self.root), (self.root / "one" / "Apeiron").resolve())

    def test_no_config_gives_none(self):
        self.assertIsNone(self.mod.graph_dir_from_config(self.root))


if __name__ == "__main__":
    unittest.main()
