#!/usr/bin/env python3
"""The tests of `harness.py` (Python 3, standard library): `python3 -m unittest -v test_harness` from this directory, or through the file named in the `tools` suite.

  Assertions  the isolation checks refuse a start whose variables point at a working service's runtime directory or port, at the live or
              real roots, or outside the output directory, and the stop signals nothing but the side's own service
  Cli         the command line refuses (exit 2, nothing written, nothing started) the real graph root, an output directory that is not empty
              or lies inside the snapshot, a bad pair of ports, a bad list of commands and a code root without `tsx`
  Start       a start call that gave up early (the code's own client waits a few seconds of the wall clock) is waited out until the lock says ready,
              and a service that ends or never gets ready is still a failed start
  ProjectGraphs  a copy of a snapshot in the older layout is put in the layout of the project graphs by `migrate-project-graphs.py` (dry run, apply, a second run that changes nothing), the
              dump of that side is copied back into `.state/` as it is, `copy_side_legacy` gives the older layout again, and a tools directory without the script is refused
  Live        a run of the demo list on the demo snapshot, with the new code on both sides, ends with no process left, the working service
              untouched, the reference copy unmigrated and the new copy migrated; a command with a status other than the one expected fails the run

Only scratch directories are used. The live cases start two services of their own in a scratch runtime directory each, on ports of 2800 to 2899, each claimed by a lock for as long as its test process lives and taken from a slice of 20 for each test class and each live case when it can.
"""
import fcntl
import json
import os
import random
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import threading
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import harness  # noqa: E402

HARNESS = os.path.join(HERE, "harness.py")
DEMO_LIST = os.path.join(HERE, "demo-commands.json")


def scratch(testcase):
    d = tempfile.mkdtemp(prefix="dh-")
    testcase.addCleanup(shutil.rmtree, d, True)
    return d


def read(path):
    with open(path, encoding="utf-8") as h:
        return h.read()


SLICE = 20
CLAIM_DIR = os.path.join(tempfile.gettempdir(), "aperas-dh-ports")
_claims = {}   # port -> the descriptor of the file whose lock this process holds on it until it ends


def claim_port(port):
    """True when this process now holds the claim on `port`: an exclusive `flock` on a file of its own in `CLAIM_DIR`, kept until the process ends (the kernel drops it then, so a
    crashed test leaves none). The test processes of one run, and of two runs at the same time, are told apart by it, which the check that a port is free cannot do: that check is
    true of a port a test has chosen but whose service has not yet bound it."""
    if port in _claims:
        return False
    os.makedirs(CLAIM_DIR, exist_ok=True)
    fd = os.open(os.path.join(CLAIM_DIR, str(port)), os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(fd)
        return False
    _claims[port] = fd
    return True


def release_ports(ports):
    """Gives up the claims on `ports` (a test that is over, a start repeated with other ports)."""
    for p in ports:
        fd = _claims.pop(p, None)
        if fd is not None:
            os.close(fd)


def free_ports(n, slot, owner=None):
    """n different free ports, claimed (see `claim_port`), from the whole range of the harness (2800 to 2899), those of the slot-th slice (2800 + 20 * slot, 20 ports) first and each
    group in a random order. The slice keeps the test classes and live cases of a run away from each other as far as it can; the claim is what makes it certain, and also
    keeps two runs at the same time apart. The claims are given up when the `owner` test case is over, or at the end of the process. A start that is refused for a port with a listener (not a test of ours) is repeated with other ports by `Live.run_list`."""
    slices = (harness.PORT_RANGE[1] - harness.PORT_RANGE[0] + 1) // SLICE
    lo = harness.PORT_RANGE[0] + SLICE * (slot % slices)   # more cases than slices share one: the claims keep them apart
    mine = list(range(lo, lo + SLICE))
    others = [p for p in range(harness.PORT_RANGE[0], harness.PORT_RANGE[1] + 1) if p not in mine]
    random.shuffle(mine)
    random.shuffle(others)
    found = []
    for p in mine + others:
        if p != harness.WORKING_PORT and harness.port_is_free(p) and claim_port(p):
            found.append(p)
        if len(found) == n:
            if owner is not None:
                owner.addCleanup(release_ports, found)
            return found
    release_ports(found)
    raise RuntimeError("no free port")


def run_cli(*args, **kw):
    env = {k: v for k, v in os.environ.items() if k != "LD_LIBRARY_PATH"}
    env.update(kw.get("env", {}))
    return subprocess.run([sys.executable, HARNESS] + list(args), capture_output=True, text=True, stdin=subprocess.DEVNULL, env=env, timeout=kw.get("timeout", 120))


# The port a fake working lock names unless a test says otherwise: the working service's real default, outside the pool of 2800 to 2899 that the sides of the tests claim from, so that no side
# of any test can be given the port a fake lock names (the harness refuses a side on the port of a working lock).
FAKE_WORKING_PORT = 2736


def fake_lock(directory, **fields):
    """A working service's run directory (`<directory>/aperas`) with a lock that names `fields`; -> the run directory."""
    run = os.path.join(directory, "aperas")
    os.makedirs(run)
    lock = {"pid": 2 ** 22 + 5, "socketPath": os.path.join(run, "apeironngn.sock"), "status": "ready", "apeironRoot": "/nowhere/Apeiron", "artifactsRoot": "/nowhere/artifacts", "httpPort": FAKE_WORKING_PORT}
    lock.update(fields)
    with open(os.path.join(run, "apeironngn.lock"), "w") as h:
        json.dump(lock, h)
    return run


class Assertions(unittest.TestCase):
    def setUp(self):
        self.out = scratch(self)
        self.world = harness.World(self.out, working_run_dirs=[], real_graph=os.path.join(self.out, "..", "no-such-real-graph"))
        self.ports = free_ports(2, 0, self)
        self.ref = harness.Side("ref", harness.MONOREPO, self.out, self.ports[0], 509, "g", project=False)
        self.new = harness.Side("new", harness.MONOREPO, self.out, self.ports[1], 509, "g")

    def refused(self, side, pattern, world=None, others=()):
        with self.assertRaisesRegex(harness.Refusal, pattern):
            harness.assert_isolated(side, world or self.world, others)

    def test_a_side_of_its_own_is_accepted(self):
        harness.assert_isolated(self.ref, self.world, [self.new])
        harness.assert_isolated(self.new, self.world, [self.ref])

    def test_refuses_the_working_services_run_directory(self):
        working = os.path.join(self.out, "ref", "run", "aperas")
        self.refused(self.ref, "runtime directory .* working service's", harness.World(self.out, working_run_dirs=[working], real_graph="/nowhere"))
        # The working service's run directory may also be the parent of the side's, or lie inside it.
        self.refused(self.ref, "working service's", harness.World(self.out, working_run_dirs=[self.out], real_graph="/nowhere"))
        self.refused(self.ref, "working service's", harness.World(self.out, working_run_dirs=[os.path.join(working, "x")], real_graph="/nowhere"))

    def test_refuses_the_environment_of_a_user_session(self):
        user = "/run/user/%d" % os.getuid()
        self.ref.env["XDG_RUNTIME_DIR"] = user
        self.refused(self.ref, "XDG_RUNTIME_DIR")
        self.ref.xdg_run = user
        self.ref.run_dir = os.path.join(user, "aperas")
        self.ref.env["APERAS_RUNTIME_DIR"] = self.ref.run_dir
        self.refused(self.ref, "outside the output directory|working service's", harness.World(self.out, working_run_dirs=[self.ref.run_dir], real_graph="/nowhere"))

    def test_refuses_a_variable_that_is_not_the_sides_own(self):
        for key in ("APERAS_RUNTIME_DIR", "XDG_CONFIG_HOME", "APERAS_HTTP_PORT") + harness.REFERENCE_ROOT_VARS:
            side = harness.Side("ref", harness.MONOREPO, self.out, self.ports[0], 509, "g", project=False)
            side.env[key] = "/elsewhere"
            self.refused(side, key)
        for key in (harness.REFERENCE_NAME_VAR, "APERAS_MACHINE_NUMBER"):
            side = harness.Side("ref", harness.MONOREPO, self.out, self.ports[0], 509, "g", project=False)
            del side.env[key]
            self.refused(side, key)
        self.ref.env["LD_LIBRARY_PATH"] = "/opt/lib"
        self.refused(self.ref, "LD_LIBRARY_PATH")

    def test_the_side_of_the_new_code_names_its_graph_by_its_project_and_the_reference_by_its_roots(self):
        """The kind of a side is the kind of its code: this checkout reads its project (`APERAS_CWD` and the config in the side's root), a code without that reads the reference's variables."""
        self.assertTrue(harness.code_reads_project(harness.MONOREPO))
        self.assertFalse(harness.code_reads_project(scratch(self)))
        self.assertTrue(self.new.project)
        self.assertFalse(self.ref.project)
        self.assertEqual(self.new.graph_env(), {harness.NEW_CWD_VAR: self.new.root})
        for key in harness.REFERENCE_ROOT_VARS + (harness.REFERENCE_NAME_VAR,):
            self.assertNotIn(key, self.new.env)
        self.assertEqual(self.new.env[harness.NEW_CWD_VAR], self.new.root)
        self.assertEqual(self.new.needles()[0], harness.NEW_CWD_VAR + "=" + self.new.root)
        self.assertEqual(self.ref.graph_env(), {harness.REFERENCE_ROOT_VARS[0]: self.ref.apeiron, harness.REFERENCE_ROOT_VARS[1]: self.ref.artifacts, harness.REFERENCE_NAME_VAR: "g"})
        self.assertNotIn(harness.NEW_CWD_VAR, self.ref.env)
        self.assertEqual(self.ref.needles()[0], harness.REFERENCE_ROOT_VARS[0] + "=" + self.ref.apeiron)
        # a caller's own APERAS_CWD or reference variables never reach a side
        with mock.patch.dict(os.environ, {harness.NEW_CWD_VAR: "/elsewhere", harness.REFERENCE_ROOT_VARS[0]: "/elsewhere/Apeiron"}):
            side = harness.Side("new", harness.MONOREPO, self.out, self.ports[1], 509, "g")
        self.assertEqual(side.env[harness.NEW_CWD_VAR], side.root)
        self.assertNotIn(harness.REFERENCE_ROOT_VARS[0], side.env)

    def test_refuses_a_new_side_whose_project_directory_is_not_its_own_or_that_still_holds_a_variable_of_the_reference(self):
        side = harness.Side("new", harness.MONOREPO, self.out, self.ports[1], 509, "g")
        side.env[harness.NEW_CWD_VAR] = "/elsewhere"
        self.refused(side, harness.NEW_CWD_VAR)
        del side.env[harness.NEW_CWD_VAR]
        self.refused(side, harness.NEW_CWD_VAR)
        for key in harness.REFERENCE_ROOT_VARS + (harness.REFERENCE_NAME_VAR,):
            side = harness.Side("new", harness.MONOREPO, self.out, self.ports[1], 509, "g")
            side.env[key] = "/x"
            self.refused(side, "%s is set in the environment of code that has retired it" % key)

    def test_the_new_side_must_hold_the_scratch_config_the_harness_wrote(self):
        side = harness.Side("new", harness.MONOREPO, self.out, self.ports[1], 509, "g")
        os.makedirs(side.root)
        with self.assertRaisesRegex(harness.Refusal, "not the scratch config"):
            harness.assert_config(side)   # none yet
        snap = scratch(self)
        harness.place_config(side, snap)
        harness.assert_config(side)
        for bad in ({"projectId": "other.test", "graphs": [{"apeiron": "./Apeiron", "artifacts": "./artifacts"}]},
                    {"projectId": harness.PROJECT_ID, "graphs": [{"apeiron": "../elsewhere/Apeiron", "artifacts": "./artifacts"}]},
                    {"projectId": harness.PROJECT_ID, "graphs": [{"apeiron": "./Apeiron", "artifacts": "./artifacts"}, {"apeiron": "./B", "artifacts": ""}]}):
            with open(side.config_path(), "w") as h:
                json.dump(bad, h)
            with self.assertRaisesRegex(harness.Refusal, "not the scratch config"):
                harness.assert_config(side)
        harness.assert_config(self.ref)   # the reference has no such config to check

    def test_the_lock_of_a_side_is_its_own_by_its_project_and_pair_or_by_its_roots(self):
        pairs = self.new.pairs()
        self.assertEqual([p["artifacts"] for p in pairs], [os.path.realpath(self.new.artifacts), os.path.realpath(self.new.threads_artifacts), ""], "the content mirror, the threads graph, the views graph")
        self.assertTrue(harness.lock_names_side({"projectId": harness.PROJECT_ID, "pairs": pairs}, self.new))
        self.assertFalse(harness.lock_names_side({"projectId": "other.test", "pairs": pairs}, self.new))
        self.assertFalse(harness.lock_names_side({"projectId": harness.PROJECT_ID, "pairs": [dict(pairs[0], apeiron="/x")] + pairs[1:]}, self.new))
        self.assertFalse(harness.lock_names_side({"projectId": harness.PROJECT_ID, "pairs": pairs[:1]}, self.new), "a lock without the project graphs is another project's")
        self.assertFalse(harness.lock_names_side({"apeironRoot": self.new.apeiron, "artifactsRoot": self.new.artifacts}, self.new), "the roots of the reference's lock do not name a project")
        self.assertTrue(harness.lock_names_side({"apeironRoot": self.ref.apeiron, "artifactsRoot": self.ref.artifacts}, self.ref))
        self.assertFalse(harness.lock_names_side({"projectId": harness.PROJECT_ID, "pairs": pairs}, self.ref))

    def test_the_live_roots_of_a_working_lock_include_the_pairs_of_a_project(self):
        run = fake_lock(os.path.join(self.out, "w"), pairs=[{"apeiron": "/live/A", "artifacts": "/live/a"}, {"apeiron": "/live/V", "artifacts": ""}], projectId="live.prj")
        roots = harness.World(self.out, working_run_dirs=[run], real_graph="/nowhere").live_roots()
        self.assertTrue({"/live/A", "/live/a", "/live/V"} <= set(roots))
        self.assertNotIn("", roots)
        self.refused(self.new, "live root", harness.World(self.out, working_run_dirs=[fake_lock(os.path.join(self.out, "w2"), pairs=[{"apeiron": self.new.apeiron, "artifacts": ""}])], real_graph="/nowhere"))

    def test_refuses_a_port_that_is_not_free_or_not_ours(self):
        self.assertNotIn(FAKE_WORKING_PORT, range(harness.PORT_RANGE[0], harness.PORT_RANGE[1] + 1), "the port a fake working lock names is outside the pool the sides of the tests claim from")
        for port, pattern in ((harness.WORKING_PORT, "outside|working service's"), (2900, "outside"), (80, "outside"), (harness.PORT_RANGE[0] - 1, "outside")):
            side = harness.Side("ref", harness.MONOREPO, self.out, port, 509, "g", project=False)
            self.refused(side, pattern)
        # The port a working service's lock names, whatever it is.
        port = self.ports[0]
        world = harness.World(self.out, working_run_dirs=[fake_lock(os.path.join(self.out, "w"), httpPort=port)], real_graph="/nowhere")
        self.refused(self.ref, "port .* working service's", world)
        # The other side's port, and a port something listens on.
        twin = harness.Side("new", harness.MONOREPO, self.out, self.ports[0], 509, "g")
        self.refused(twin, "port .* side ref", others=[self.ref])
        s = socket.socket()
        self.addCleanup(s.close)
        s.bind(("127.0.0.1", self.ports[1]))
        s.listen(1)
        self.refused(self.new, "listens on the port")

    def test_refuses_the_live_roots_and_the_real_graph(self):
        real = os.path.join(self.out, "live-graph")
        for root_field in ("apeiron", "artifacts"):
            side = harness.Side("ref", harness.MONOREPO, self.out, self.ports[0], 509, "g", project=False)
            setattr(side, root_field, os.path.join(real, "Apeiron" if root_field == "apeiron" else "artifacts"))
            side.env[harness.REFERENCE_ROOT_VARS[0]], side.env[harness.REFERENCE_ROOT_VARS[1]] = side.apeiron, side.artifacts
            self.refused(side, "live root|outside", harness.World(self.out, working_run_dirs=[], real_graph=real))
        # A real graph that holds the side's roots, and the roots a working service's lock names.
        self.refused(self.ref, "live root", harness.World(self.out, working_run_dirs=[], real_graph=self.out))
        for field in ("apeironRoot", "artifactsRoot"):
            lock = fake_lock(os.path.join(self.out, "w"), **{field: self.ref.apeiron if field == "apeironRoot" else self.ref.artifacts})
            self.refused(self.ref, "live root", harness.World(self.out, working_run_dirs=[lock], real_graph="/nowhere"))
            shutil.rmtree(os.path.join(self.out, "w"))

    def test_refuses_the_real_graph_beside_this_checkout_by_default(self):
        side = harness.Side("ref", harness.MONOREPO, self.out, self.ports[0], 509, "g", project=False)
        side.apeiron = os.path.join(harness.REAL_GRAPH, "Apeiron")
        side.env[harness.REFERENCE_ROOT_VARS[0]] = side.apeiron
        self.refused(side, "live root|outside", harness.World(self.out, working_run_dirs=[]))

    def test_refuses_roots_and_run_directories_outside_the_output_directory(self):
        elsewhere = scratch(self)
        side = harness.Side("ref", harness.MONOREPO, elsewhere, self.ports[0], 509, "g", project=False)
        self.refused(side, "outside the output directory")

    def test_refuses_a_root_outside_the_output_directory_that_is_not_a_live_one(self):
        elsewhere = scratch(self)
        for field, var in zip(("apeiron", "artifacts"), harness.REFERENCE_ROOT_VARS):
            side = harness.Side("ref", harness.MONOREPO, self.out, self.ports[0], 509, "g", project=False)
            setattr(side, field, os.path.join(elsewhere, field))
            side.env[var] = os.path.join(elsewhere, field)
            self.refused(side, "root .* outside the output directory")

    def test_refuses_a_side_that_already_has_a_lock_a_socket_or_a_process(self):
        os.makedirs(self.ref.run_dir)
        with open(self.ref.socket_path(), "w"):
            pass
        self.refused(self.ref, "socket exists")
        os.remove(self.ref.socket_path())
        with open(os.path.join(self.ref.run_dir, "apeironngn.lock"), "w") as h:
            h.write("{}")
        self.refused(self.ref, "lock exists")
        os.remove(os.path.join(self.ref.run_dir, "apeironngn.lock"))
        env = dict(os.environ, **{harness.REFERENCE_ROOT_VARS[0]: self.ref.apeiron})
        p = subprocess.Popen(["sleep", "30"], env=env)
        self.addCleanup(p.wait)
        self.addCleanup(p.kill)
        self.refused(self.ref, "already run")

    def test_refuses_a_socket_path_that_is_too_long(self):
        long_out = os.path.join(self.out, "x" * 90)
        side = harness.Side("ref", harness.MONOREPO, long_out, self.ports[0], 509, "g", project=False)
        self.refused(side, "socket path", harness.World(long_out, working_run_dirs=[], real_graph="/nowhere"))

    def test_never_signals_a_process_that_is_not_the_services_of_the_side(self):
        sleeper = subprocess.Popen(["sleep", "30"])
        self.addCleanup(sleeper.wait)
        self.addCleanup(sleeper.kill)
        for pid, pattern in ((os.getpid(), "this process"), (sleeper.pid, "command line")):
            with self.assertRaisesRegex(harness.Refusal, pattern):
                harness.verify_ours(self.ref, pid, self.world)
        # A working service's pid is refused even when the check on the process would otherwise pass.
        working = harness.World(self.out, working_run_dirs=[fake_lock(os.path.join(self.out, "w"), pid=sleeper.pid)], real_graph="/nowhere")
        with self.assertRaisesRegex(harness.Refusal, "working service's lock names it"):
            harness.verify_ours(self.ref, sleeper.pid, working)
        # A side whose lock names a process that is not its service: the stop leaves it running and says so.
        os.makedirs(self.ref.run_dir)
        with open(os.path.join(self.ref.run_dir, "apeironngn.lock"), "w") as h:
            json.dump({"pid": sleeper.pid}, h)
        info = harness.stop_side(self.ref, self.world, 1)
        self.assertEqual(info["signal"], None)
        self.assertEqual(len(info["unverified"]), 1)
        self.assertIsNone(sleeper.poll(), "the process was signalled")
        self.assertEqual(self.world.signalled, set())

    def test_the_refusal_to_signal_holds_whatever_the_locks_say(self):
        """The service of a side that a lock of its own names but is not a service of the side's code is never signalled, a working lock naming the same pid or not."""
        sleeper = subprocess.Popen(["sleep", "30"])
        self.addCleanup(sleeper.wait)
        self.addCleanup(sleeper.kill)
        os.makedirs(self.ref.run_dir)
        with open(os.path.join(self.ref.run_dir, "apeironngn.lock"), "w") as h:
            json.dump({"pid": sleeper.pid}, h)
        worlds = [harness.World(self.out, working_run_dirs=[], real_graph="/nowhere"),
                  harness.World(self.out, working_run_dirs=[fake_lock(os.path.join(self.out, "w1"), pid=sleeper.pid)], real_graph="/nowhere"),
                  harness.World(self.out, working_run_dirs=[fake_lock(os.path.join(self.out, "w2"), pid=2 ** 22 + 7)], real_graph="/nowhere")]
        for world in worlds:
            info = harness.stop_side(self.ref, world, 1)
            self.assertEqual(info["signal"], None)
            self.assertEqual(len(info["unverified"]), 1)
            self.assertIsNone(sleeper.poll(), "the process was signalled")
            self.assertEqual(world.signalled, set())
            self.assertTrue(world.untouched(world.pids()))
        # The world itself refuses a pid a working lock names, before it records or sends anything.
        with self.assertRaisesRegex(harness.Refusal, "working service's lock names it"):
            worlds[1].signal(sleeper.pid, signal.SIGKILL)
        self.assertIsNone(sleeper.poll())
        self.assertEqual(worlds[1].signalled, set())

    def test_untouched_means_no_working_pid_was_signalled_not_that_the_working_pids_are_alive(self):
        # A working lock names a scratch process that ends by itself (the idle stop of the working service): nobody signalled it, so the verdict stays true.
        stand_in = subprocess.Popen(["sleep", "30"])
        self.addCleanup(stand_in.wait)
        self.addCleanup(stand_in.kill)
        world = harness.World(self.out, working_run_dirs=[fake_lock(os.path.join(self.out, "w"), pid=stand_in.pid)], real_graph="/nowhere")
        at_start = sorted(world.pids())
        self.assertEqual(at_start, [stand_in.pid])
        stand_in.kill()
        stand_in.wait()
        self.assertFalse(harness.is_alive(stand_in.pid))
        self.assertTrue(world.untouched(at_start))
        # ... and with the lock gone as well (a service that stopped leaves no lock).
        os.remove(os.path.join(self.out, "w", "aperas", "apeironngn.lock"))
        self.assertEqual(world.pids(), set())
        self.assertTrue(world.untouched(at_start))
        # The verdict can still be false: a pid the lock named at the start that the harness did signal.
        victim = subprocess.Popen(["sleep", "30"])
        self.addCleanup(victim.wait)
        self.addCleanup(victim.kill)
        world.signal(victim.pid, signal.SIGKILL)
        victim.wait()
        self.assertEqual(world.signalled, {victim.pid})
        self.assertFalse(world.untouched(at_start + [victim.pid]))
        self.assertTrue(world.untouched(at_start))


class Cli(unittest.TestCase):
    def setUp(self):
        self.dir = scratch(self)
        self.snap = os.path.join(self.dir, "snap")
        harness.write_demo_snapshot(self.snap)
        self.out = os.path.join(self.dir, "out")
        self.ports = ",".join(str(p) for p in free_ports(2, 1, self))

    def refused(self, *args, pattern="", out_made=False):
        r = run_cli(*args)
        self.assertEqual(r.returncode, 2, r.stdout + r.stderr)
        self.assertRegex(r.stderr, pattern)
        if not out_made:
            self.assertFalse(os.path.exists(self.out), "an output directory was made for a refused run")
        return r

    def args(self, **over):
        a = {"--snapshot": self.snap, "--out": self.out, "--commands": DEMO_LIST, "--ports": self.ports}
        a.update(over)
        return [x for kv in a.items() for x in kv if x is not None]

    def test_refuses_the_real_graph_root(self):
        self.refused(*self.args(**{"--snapshot": harness.REAL_GRAPH}), pattern="real graph root")

    def test_refuses_an_output_directory_that_is_not_empty_or_lies_in_the_snapshot_or_in_the_real_graph(self):
        os.makedirs(self.out)
        with open(os.path.join(self.out, "x"), "w"):
            pass
        self.refused(*self.args(), pattern="not empty", out_made=True)
        self.assertEqual(os.listdir(self.out), ["x"])
        shutil.rmtree(self.out)
        self.refused(*self.args(**{"--out": os.path.join(self.snap, "inside")}), pattern="lies inside|holds")
        self.refused(*self.args(**{"--out": os.path.join(harness.REAL_GRAPH, "..", "AperasKG", "out-of-a-test")}), pattern="lies inside|holds")
        self.assertFalse(os.path.exists(os.path.join(harness.REAL_GRAPH, "out-of-a-test")))

    def test_refuses_a_snapshot_without_apeiron_or_artifacts(self):
        shutil.rmtree(os.path.join(self.snap, "artifacts"))
        self.refused(*self.args(), pattern="no artifacts/")
        self.refused(*self.args(**{"--snapshot": os.path.join(self.dir, "none")}), pattern="no Apeiron/")

    def test_refuses_bad_ports(self):
        p = self.ports.split(",")[0]   # a port of this class's own slice: another test's service may listen on any other, and that is a different refusal
        for ports in ("2736," + p, p + "," + p, p, "a,b", p + ",2900", p + ",2735"):
            self.refused(*self.args(**{"--ports": ports}), pattern="--ports|outside|working service")

    def test_refuses_a_bad_list_of_commands(self):
        bad = os.path.join(self.dir, "bad.json")
        for text, pattern in (("not json", "cannot be read"), ("[]", "non-empty"), ('[{"args": []}]', "args"), ('[{"args": ["tree"], "x": 1}]', "unknown keys"),
                              ('[{"args": ["tree"], "timeout": "5"}]', "wrong type"), ('{"args": ["tree"]}', "JSON list"),
                              ('[{"fs": [{"op": "nonsense"}]}]', "fs"), ('[{"args": ["tree"], "hangs": ["both"]}]', "hangs"), ('[{"name": "x"}]', "args"), ('{"commands": [{"args": ["tree"]}], "final_flush": 1}', "final_flush")):
            with open(bad, "w") as h:
                h.write(text)
            self.refused(*self.args(**{"--commands": bad}), pattern=pattern)
        self.refused(*self.args(**{"--commands": os.path.join(self.dir, "none.json")}), pattern="cannot be read")

    def test_refuses_a_code_root_without_tsx_and_a_missing_flag(self):
        self.refused(*self.args(**{"--reference-code": scratch(self)}), pattern="has no node_modules")
        self.refused("--snapshot", self.snap, pattern="required")
        self.refused(*self.args(**{"--bogus": "1"}), pattern="usage error")

    def test_the_demo_snapshot_needs_an_empty_directory(self):
        self.assertEqual(run_cli("--demo-snapshot", self.snap).returncode, 2)
        self.assertEqual(run_cli("--demo-snapshot", os.path.join(self.dir, "fresh")).returncode, 0)


def older_root(directory):
    """A project directory in the older layout: the main graph, a threads graph in `Apeiron/.state/` (one thread document under the `.threads` folder, which the root folder of the main graph lists), a view and a projection."""
    def w(rel, docs):
        os.makedirs(os.path.dirname(os.path.join(directory, rel)), exist_ok=True)
        with open(os.path.join(directory, rel), "w", encoding="utf-8") as h:
            h.write(json.dumps(docs, indent=2, ensure_ascii=False) + "\n")
    root, hold, art, blk = "FolderNode:00R0000000001", "FolderNode:00R0000000002", "ArtifactNode:00R0000000003", "BlockNode:00R0000000004"
    w("Apeiron/FolderNode.jsonld", [{"@id": root, "@type": "FolderNode", "title": "Artifacts", "path": ".", "children": [hold]}])
    for kind in ("ArtifactNode", "BlockNode", "Profile"):
        w("Apeiron/%s.jsonld" % kind, [])
    w("Apeiron/.state/FolderNode.jsonld", [{"@id": hold, "@type": "FolderNode", "holder": True, "title": ".threads", "parent": root, "path": ".threads", "children": [art]}])
    w("Apeiron/.state/ArtifactNode.jsonld", [{"@id": art, "@type": "ArtifactNode", "title": "coder.md", "parent": hold, "children": [blk], "path": ".threads/coder.md"}])
    w("Apeiron/.state/BlockNode.jsonld", [{"@id": blk, "@type": "BlockNode", "title": "# Coder thread", "parent": art, "type": "heading", "children": []}])
    w("Apeiron/.state/TreeView.jsonld", [{"@id": "TreeView:00R0000000005", "@type": "TreeView", "profile": "Profile:00CA03JXD8000", "name": "default", "unfolds": [art], "root": art}])
    os.makedirs(os.path.join(directory, "artifacts", ".threads"), exist_ok=True)
    with open(os.path.join(directory, "artifacts", ".threads", "coder.md"), "w", encoding="utf-8") as h:
        h.write("# Coder thread\n")
    with open(os.path.join(directory, "aperas.config.json"), "w", encoding="utf-8") as h:
        json.dump({"projectId": "older.test", "graphs": [{"apeiron": "./Apeiron", "artifacts": "./artifacts"}]}, h)


class ProjectGraphs(unittest.TestCase):
    def side(self):
        from types import SimpleNamespace
        root = os.path.join(scratch(self), "new")
        older_root(root)
        return SimpleNamespace(name="new", project=True, root=root, apeiron=os.path.join(root, "Apeiron"), artifacts=os.path.join(root, "artifacts"),
                               threads_apeiron=os.path.join(root, ".threads", "Apeiron"), views=os.path.join(root, ".views"))

    def test_the_copy_is_moved_by_the_script_and_the_second_run_changes_nothing(self):
        side = self.side()
        got = harness.migrate_project_graphs(side, HERE + "/..")
        self.assertEqual({k: v["status"] for k, v in got.items()}, {"dry": 0, "apply": 0, "again": 0})
        self.assertIn("MIGRATION: dry run, nothing written", got["dry"]["stdout"])
        self.assertIn("MIGRATION: done", got["apply"]["stdout"])
        self.assertIn("MIGRATION: nothing to do", got["again"]["stdout"])
        self.assertEqual(sorted(os.listdir(side.threads_apeiron)), ["ArtifactNode.jsonld", "BlockNode.jsonld", "FolderNode.jsonld"])
        self.assertTrue(os.path.isfile(os.path.join(side.views, "TreeView.jsonld")))
        self.assertTrue(os.path.isfile(os.path.join(side.root, ".threads", "artifacts", "coder.md")))
        self.assertEqual(json.loads(read(os.path.join(side.threads_apeiron, "ArtifactNode.jsonld")))[0]["path"], "coder.md")
        self.assertFalse(os.path.exists(os.path.join(side.apeiron, ".state", "BlockNode.jsonld")))

    def test_the_reference_code_keeps_the_older_layout(self):
        side = self.side()
        side.project = False
        self.assertIsNone(harness.migrate_project_graphs(side, HERE + "/.."))
        self.assertTrue(os.path.isfile(os.path.join(side.apeiron, ".state", "BlockNode.jsonld")))

    def test_a_failure_of_the_script_is_a_failure_of_the_run(self):
        side = self.side()
        with open(os.path.join(side.apeiron, ".state", "stray.jsonld"), "w") as h:
            h.write("[]")
        with self.assertRaises(harness.Failure) as e:
            harness.migrate_project_graphs(side, HERE + "/..")
        self.assertIn("ended with status 2", str(e.exception))
        self.assertTrue(os.path.isfile(os.path.join(side.apeiron, ".state", "BlockNode.jsonld")), "nothing was moved")

    def test_a_dump_is_copied_back_into_state_as_it_is_and_the_older_layout_is_made_again_for_a_snapshot(self):
        side = self.side()
        before = {f: read(os.path.join(side.apeiron, f)) for f in ("FolderNode.jsonld", ".state/FolderNode.jsonld", ".state/ArtifactNode.jsonld", ".state/BlockNode.jsonld", ".state/TreeView.jsonld")}
        harness.migrate_project_graphs(side, HERE + "/..")
        dump = os.path.join(scratch(self), "dump")
        harness.copy_side_apeiron(side, dump)
        self.assertEqual(json.loads(read(os.path.join(dump, ".state", "ArtifactNode.jsonld")))[0]["path"], "coder.md", "the dump keeps what the script wrote")
        self.assertEqual(json.loads(read(os.path.join(dump, ".state", "FolderNode.jsonld")))[0]["path"], ".")
        legacy = os.path.join(scratch(self), "legacy")
        harness.copy_side_legacy(side, legacy)
        for f, text in before.items():
            self.assertEqual(read(os.path.join(legacy, f)), text, f)

    def test_a_tools_directory_without_the_script_is_refused(self):
        tools = os.path.join(scratch(self), "tools")
        os.makedirs(tools)
        shutil.copy(os.path.join(HERE, "..", "migrate-mirror.py"), tools)
        snap = os.path.join(scratch(self), "snap")
        harness.write_demo_snapshot(snap)
        out = os.path.join(scratch(self), "out")
        r = run_cli("--snapshot", snap, "--out", out, "--commands", DEMO_LIST, "--ports", "2890,2891", "--tools", tools)
        self.assertEqual(r.returncode, 2, r.stdout + r.stderr)
        self.assertIn("migrate-project-graphs.py is not in", r.stderr)
        self.assertFalse(os.path.exists(out))


class Start(unittest.TestCase):
    """The wait for a service the code's own start call gave up on: no process is started, the run of `aperas` and the checks of the pid are replaced."""

    def setUp(self):
        self.dir = scratch(self)
        self.side = harness.Side("ref", harness.MONOREPO, os.path.join(self.dir, "out"), 2800, 509, "g", project=False)
        os.makedirs(self.side.run_dir)
        self.lock_path = os.path.join(self.side.run_dir, "apeironngn.lock")
        for name, value in (("assert_isolated", lambda *a: None), ("verify_ours", lambda *a: None)):
            patcher = mock.patch.object(harness, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def write_lock(self, status, pid=None):
        lock = {"pid": os.getpid() if pid is None else pid, "status": status, "socketPath": self.side.socket_path(), "apeironRoot": self.side.apeiron,
                "artifactsRoot": self.side.artifacts, "httpPort": self.side.port}
        with open(self.lock_path + ".part", "w") as h:
            json.dump(lock, h)
        os.replace(self.lock_path + ".part", self.lock_path)

    def start(self, result, timeout=10):
        with mock.patch.object(harness, "run_aperas", return_value=result):
            return harness.start_side(self.side, harness.World(self.dir, working_run_dirs=[]), [], timeout)

    LATE = {"status": 1, "seconds": 5.0, "stdout": "", "stderr": "[aperas] Failed: ApeironNgn service did not become ready in time", "timed_out": False}

    def test_a_start_call_that_gave_up_early_is_waited_out_until_the_lock_says_ready(self):
        self.write_lock("starting")
        timer = threading.Timer(1.0, self.write_lock, ("ready",))
        timer.start()
        self.addCleanup(timer.join)
        t = time.time()
        info = self.start(self.LATE)
        self.assertGreaterEqual(time.time() - t, 0.9)
        self.assertTrue(info["late"])
        self.assertEqual(info["lock"]["status"], "ready")

    def test_a_service_that_ends_or_never_gets_ready_is_still_a_failed_start(self):
        self.write_lock("starting", pid=2 ** 22 + 5)   # no such process: the wait ends at once, whatever the timeout
        with self.assertRaisesRegex(harness.Failure, "did not start"):
            self.start(self.LATE, timeout=3600)
        self.write_lock("starting")   # alive and never ready: the wait ends at the start timeout
        t = time.time()
        with self.assertRaisesRegex(harness.Failure, "did not start"):
            self.start(self.LATE, timeout=0.5)
        self.assertGreaterEqual(time.time() - t, 0.4)

    def test_another_failure_of_the_start_call_is_not_waited_for(self):
        self.write_lock("starting")
        with mock.patch.object(harness, "wait_ready") as wait, self.assertRaisesRegex(harness.Failure, "did not start"):
            self.start(dict(self.LATE, stderr="[aperas] Failed: something else"))
        wait.assert_not_called()


class Ports(unittest.TestCase):
    """The ports the live cases choose are claimed: two test processes of one run, which choose at the same time, never get the same one."""

    def test_a_claimed_port_is_refused_to_another_process_until_it_is_released(self):
        code = "import sys; sys.path.insert(0, %r); import test_harness as th; print(th.claim_port(int(sys.argv[1])))" % HERE
        other = lambda port: subprocess.run([sys.executable, "-I", "-c", code, str(port)], capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=60).stdout.strip()
        # A port `free_ports` chose is refused to another process while this one holds it.
        [port] = free_ports(1, 1, self)
        self.assertEqual(other(port), "False")
        # Giving a claim up and taking it again is tried on a number that is not a port of the range, and that is this process's alone (its pid): no other test process, of this run or of a
        # run at the same time, chooses it, which it could with a port of the range as soon as this one let go of it (the window between the release and the other process's claim).
        private = 100000 + os.getpid()
        self.assertNotIn(private, range(harness.PORT_RANGE[0], harness.PORT_RANGE[1] + 1))
        self.assertTrue(claim_port(private))
        self.addCleanup(release_ports, [private])
        self.addCleanup(lambda: os.path.exists(os.path.join(CLAIM_DIR, str(private))) and os.remove(os.path.join(CLAIM_DIR, str(private))))
        self.assertEqual(other(private), "False")
        release_ports([private])
        self.assertEqual(other(private), "True")
        self.assertTrue(claim_port(private))   # the child process is over: its claim went with it

    def test_the_same_slice_gives_different_ports_and_the_range_is_used_when_the_slice_is_used_up(self):
        first = free_ports(SLICE, 1, self)
        second = free_ports(2, 1, self)
        self.assertEqual(len(set(first + second)), SLICE + 2)
        self.assertTrue(all(harness.PORT_RANGE[0] <= p <= harness.PORT_RANGE[1] for p in first + second))


class LiveBase(unittest.TestCase):
    """Two services of the new code, one on each side, on the demo snapshot: the harness's own run, with the reference code standing in for `Aperas/`. The cases are in `Live`
    and, for the keys of a list that piece 4 added, in `test_steps.py`, which uses this class as its base (it has no case of its own)."""

    def setUp(self):
        self.dir = scratch(self)
        self.snap = os.path.join(self.dir, "snap")
        harness.write_demo_snapshot(self.snap)
        self.out = os.path.join(self.dir, "out")
        self.slot = 2 + sorted(m for m in dir(self) if m.startswith("test_")).index(self._testMethodName)
        self.ports = ",".join(str(p) for p in free_ports(2, self.slot, self))
        self.before = harness.manifest(self.snap)

    def run_list(self, path, *extra):
        """The harness's run of `path` -> its process. A start refused because something listens on a port (a test run of another process at the same time took one of
        this case's ports between the choice and the start) writes and starts nothing that stays, so it is repeated with other ports, up to five times."""
        for attempt in range(5):
            r = run_cli("--snapshot", self.snap, "--out", self.out, "--commands", path, "--ports", self.ports, "--reference-code", harness.MONOREPO, *extra)
            if r.returncode != 2 or "something listens on the port" not in r.stderr + r.stdout:
                return r
            shutil.rmtree(self.out, True)
            self.ports = ",".join(str(p) for p in free_ports(2, self.slot, self))
        return r

    def own_processes(self):
        return harness.processes_with_env(["XDG_RUNTIME_DIR=" + os.path.join(self.out, side, "run") for side in ("ref", "new")])

    def results(self):
        with open(os.path.join(self.out, "results.json")) as h:
            return json.load(h)


class Live(LiveBase):
    def test_the_demo_list_runs_on_both_sides_and_leaves_nothing(self):
        working = {pid for pid in harness.World(self.out).pids() if harness.is_alive(pid)}
        r = self.run_list(DEMO_LIST)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("DIFFERENTIAL RUN: COMPLETE", r.stdout)
        res = self.results()
        self.assertEqual([c["name"] for c in res["commands"]], ["track", "ingest", "tree", "final-flush"])
        for c in res["commands"]:
            for side in ("ref", "new"):
                self.assertEqual(c[side]["status"], 0, c)
        # Each command's output is kept, and the tree is the one the ingest made on each side.
        for side in ("ref", "new"):
            tree = read(os.path.join(self.out, "commands", "003-tree.%s.stdout" % side))
            self.assertIn("## Beta Section", tree)
            self.assertTrue(os.path.isdir(os.path.join(self.out, "dumps", side, "Apeiron")))
        # The reference copy is the snapshot's; the new copy is migrated (the profile Dinh Le gets its kind).
        profile = lambda side: read(os.path.join(self.out, side, "Apeiron", "Profile.jsonld"))
        self.assertNotIn('"kind"', read(os.path.join(self.snap, "Apeiron", "Profile.jsonld")))
        self.assertNotIn('"kind"', profile("ref").split("dinhlx")[1][:200])
        self.assertIn('"kind": "human"', profile("new"))
        self.assertEqual(res["copies"]["ref"], res["copies"]["new"])
        self.assertNotEqual(res["copies"]["newMigrated"], res["copies"]["new"])
        # Two different services on two ports, none of them the working one; nothing left running; the working service and the snapshot untouched.
        pids = {s["pid"] for s in res["starts"].values()}
        self.assertEqual(len(pids), 2)
        self.assertFalse(pids & working)
        self.assertEqual(self.own_processes(), [])
        self.assertEqual(res["processesLeft"], [])
        self.assertTrue(res["working"]["untouched"])
        self.assertEqual(res["working"]["signalled"], [])
        self.assertIn("untouched (no working pid was signalled by the harness", r.stdout)
        self.assertEqual(harness.manifest(self.snap), self.before)
        # every command was given to a service that answers; a wait of 0.5 s or more would be listed (a demo service is not busy), and every start is timed until it answers
        self.assertEqual(res["busyBefore"], {"ref": [], "new": []})
        self.assertTrue(all("answeringAfter" in s for s in res["starts"].values()))
        self.assertEqual(res["problems"], [])

    def test_a_working_pid_that_dies_during_the_run_leaves_untouched_true(self):
        # A scratch process stands in for the working service: its lock names it, and it ends by itself while the run is under way.
        working = os.path.join(self.dir, "work")
        stand_in = subprocess.Popen(["sleep", "3"])
        self.addCleanup(stand_in.wait)
        self.addCleanup(stand_in.kill)
        fake_lock(working, pid=stand_in.pid)
        path = os.path.join(self.dir, "list.json")
        with open(path, "w") as h:
            json.dump({"final_flush": False, "commands": [{"name": "wait", "wait": 5}, {"name": "tree", "args": ["tree", "cmd_demo/none.md"], "status": 1}]}, h)
        r = None
        for attempt in range(5):
            r = run_cli("--snapshot", self.snap, "--out", self.out, "--commands", path, "--ports", self.ports, "--reference-code", harness.MONOREPO, env={"XDG_RUNTIME_DIR": working})
            if r.returncode != 2 or "something listens on the port" not in r.stderr + r.stdout:
                break
            shutil.rmtree(self.out, True)
            self.ports = ",".join(str(p) for p in free_ports(2, self.slot, self))
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        res = self.results()
        self.assertIn(stand_in.pid, res["working"]["pids"])   # (the default run directories are seen too: a real working service is in the list as well)
        self.assertIsNotNone(stand_in.poll(), "the stand-in was to end during the run")
        self.assertFalse(harness.is_alive(stand_in.pid))
        self.assertEqual(res["working"]["signalled"], [])
        self.assertTrue(res["working"]["untouched"])
        self.assertEqual(res["problems"], [])
        self.assertEqual(self.own_processes(), [])

    def test_an_unexpected_status_fails_the_run_and_the_services_are_still_stopped(self):
        path = os.path.join(self.dir, "list.json")
        with open(path, "w") as h:
            json.dump([{"name": "missing", "args": ["show", "cmd_demo/none.md"], "status": 0}, {"name": "tree", "args": ["tree", "cmd_demo/none.md"], "stdin": "ignored\n"}], h)
        r = self.run_list(path)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn("DIFFERENTIAL RUN: FAILED", r.stdout)
        self.assertRegex(r.stdout, r"command 1 \(missing\) on the side ref ended with status \d+, not the expected 0")
        self.assertEqual(self.own_processes(), [])
        self.assertEqual(self.results()["processesLeft"], [])

    def test_a_command_that_outlives_its_timeout_is_killed_and_reported(self):
        path = os.path.join(self.dir, "list.json")
        with open(path, "w") as h:
            json.dump([{"name": "slow", "args": ["tree", "cmd_demo/beta.md"], "timeout": 0.05}], h)
        r = self.run_list(path)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertRegex(r.stdout, r"outlived its timeout and was killed")
        self.assertEqual(self.own_processes(), [])


if __name__ == "__main__":
    unittest.main()
