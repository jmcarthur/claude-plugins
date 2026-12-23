"""Tests of bin/haskell-ghcid against a fake ghcid that speaks the server protocol."""
import fcntl
import importlib.machinery
import importlib.util
import io
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import textwrap
import threading
import time
import unittest
import unittest.mock

SCRIPT = pathlib.Path(__file__).resolve().parent.parent / 'bin' / 'haskell-ghcid'
_loader = importlib.machinery.SourceFileLoader('haskell_ghcid', str(SCRIPT))
_spec = importlib.util.spec_from_loader('haskell_ghcid', _loader)
hg = importlib.util.module_from_spec(_spec)
_loader.exec_module(hg)

# A stand-in for the ghcid fork: it listens on --server-socket, pushes a diag line on connect, and answers
# {"type":"diagnostics"} as FAKE_MODE says: with FAKE_REPLY's payload ("reply"), after FAKE_DELAY seconds;
# never ("silent"); or with an err line ("old", like a ghcid without the request). "noflag" exits at once the
# way cmdargs does for an unknown flag.
FAKE = textwrap.dedent('''\
    import json, os, signal, socket, sys, time
    mode = os.environ.get('FAKE_MODE', 'reply')
    args = sys.argv[1:]
    with open(os.environ['FAKE_ARGS'], 'w') as f:
        json.dump({'args': args, 'cwd': os.getcwd()}, f)
    if mode == 'noflag':
        print('Unknown flag: --server-socket=x')
        sys.exit(1)
    path = [a.split('=', 1)[1] for a in args if a.startswith('--server-socket=')][0]
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.bind(path)
    s.listen(4)
    def bye(*_):
        os.unlink(path)
        sys.exit(0)
    signal.signal(signal.SIGTERM, bye)
    print('Loading cabal repl ...', flush=True)
    while True:
        conn, _ = s.accept()
        conn.sendall(json.dumps({'type': 'diag', 'payload': 'All good'}).encode() + b'\\n')
        data = b''
        while b'\\n' not in data:
            chunk = conn.recv(4096)
            if not chunk:
                break
            data += chunk
        if mode == 'silent':
            continue
        if mode == 'old':
            conn.sendall(b'{"type":"err","payload":"Invalid request payload"}\\n')
            conn.close()
            continue
        time.sleep(float(os.environ.get('FAKE_DELAY', '0')))
        conn.sendall(json.dumps({'type': 'diag', 'payload': 'pushed after a reload'}).encode() + b'\\n')
        with open(os.environ['FAKE_REPLY']) as f:
            payload = json.load(f)
        conn.sendall(json.dumps({'type': 'diagnostics', 'payload': payload}).encode() + b'\\n')
        conn.close()
''')


class Fake(unittest.TestCase):
    def setUp(self):
        self.tmp = pathlib.Path(tempfile.mkdtemp(prefix='hg-'))
        self.project = self.tmp / 'shapes'
        (self.project / 'src' / 'Shapes').mkdir(parents=True)
        (self.project / 'app').mkdir()
        (self.project / 'dist-newstyle' / 'build').mkdir(parents=True)
        (self.project / 'shapes.cabal').write_text('cabal-version: 3.0\nname: shapes\n')
        (self.project / 'src' / 'Shapes' / 'Area.hs').write_text('module Shapes.Area where\n')
        (self.project / 'app' / 'Main.hs').write_text('main = pure ()\n')
        (self.project / 'dist-newstyle' / 'build' / 'Gen.hs').write_text('')
        fake = self.tmp / 'ghcid'
        fake.write_text(f'#!{sys.executable}\n' + FAKE)
        fake.chmod(0o755)
        self.reply = self.tmp / 'reply.json'
        self.args = self.tmp / 'args.json'
        self.env = {
            'GHCID': str(fake),
            'HASKELL_PLUGIN_DIR': str(self.tmp / 'state'),
            'HASKELL_GHCID_IDLE': '60',
            'FAKE_REPLY': str(self.reply),
            'FAKE_ARGS': str(self.args),
            'FAKE_MODE': 'reply',
        }
        self.patch = unittest.mock.patch.dict(os.environ, self.env)
        self.patch.start()
        self.server = hg.Server(self.project)

    def tearDown(self):
        hg.stop(self.server)
        self.patch.stop()
        subprocess.run(['rm', '-rf', str(self.tmp)])

    def give(self, payload):
        self.reply.write_text(json.dumps(payload))

    def check(self, timeout=20.0, max_chars=hg.MAX_CHARS):
        return hg.check(self.server, None, timeout, max_chars)


class Root(unittest.TestCase):
    def test_the_nearest_folder_with_a_project_file_is_the_root(self):
        with tempfile.TemporaryDirectory() as d:
            root = pathlib.Path(d) / 'shapes'
            (root / 'src' / 'Shapes').mkdir(parents=True)
            (root / 'cabal.project').write_text('packages: .\n')
            leaf = root / 'src' / 'Shapes' / 'Area.hs'
            leaf.write_text('')
            self.assertEqual(hg.find_root(leaf), root.resolve())
            self.assertEqual(hg.find_root(root / 'src'), root.resolve())

    def test_a_folder_with_no_project_file_above_is_its_own_root(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(hg.find_root(d), pathlib.Path(d).resolve())

    def test_the_watched_folders_hold_sources_and_skip_build_output(self):
        with tempfile.TemporaryDirectory() as d:
            root = pathlib.Path(d)
            for path in ('src/A/B.hs', 'test/Spec.lhs', 'dist-newstyle/x/C.hs', '.hidden/D.hs', 'docs/notes.md', 'Setup.hs'):
                (root / path).parent.mkdir(parents=True, exist_ok=True)
                (root / path).write_text('')
            self.assertEqual(hg.source_dirs(root), ['src', 'test'])


def unit(pkg, component, id, exe_depends=(), style='local'):
    return {'type': 'configured', 'style': style, 'pkg-name': pkg, 'component-name': component, 'id': id,
            'exe-depends': list(exe_depends)}


# An invented project: shapes, with two libraries, an executable, a generator the tests run, and a test suite.
PLAN = {'compiler-id': 'ghc-9.10.2', 'install-plan': [
    unit('base', 'lib', 'base-4.20.0.0', style=None),
    unit('shapes', 'lib', 'shapes-0.1-inplace'),
    unit('shapes', 'lib:shapes-draw', 'shapes-0.1-inplace-shapes-draw'),
    unit('shapes', 'exe:shapes', 'shapes-0.1-inplace-shapes'),
    unit('shapes', 'exe:gen-cases', 'shapes-0.1-inplace-gen-cases'),
    unit('shapes', 'test:shapes-tests', 'shapes-0.1-inplace-shapes-tests',
         ['shapes-0.1-inplace-gen-cases', 'hspec-discover-2.11-e-hspec-discover-1a2b']),
    unit('shapes', 'setup', 'shapes-0.1-inplace-setup'),
]}


class Command(unittest.TestCase):
    def test_versions_are_read_from_cabal_and_from_a_compiler_id(self):
        self.assertEqual(hg.version('3.16.0.0\n'), (3, 16, 0, 0))
        self.assertEqual(hg.version('ghc-9.14.1'), (9, 14, 1))

    def test_every_local_component_loads_but_one_that_needs_a_local_executable(self):
        loaded, left_out = hg.repl_targets(PLAN)
        self.assertEqual([t for t, _ in loaded], ['shapes:exe:gen-cases', 'shapes:exe:shapes',
                                                  'shapes:lib:shapes', 'shapes:lib:shapes-draw'])
        self.assertEqual(left_out, [('shapes:test:shapes-tests', ['shapes:exe:gen-cases'])])

    def test_the_command_loads_them_in_one_ghci_and_names_what_it_left_out(self):
        with unittest.mock.patch.object(hg, 'cabal_plan', return_value=(PLAN, None)):
            command, notes = hg.repl_command(pathlib.Path('/p'), (3, 14, 2, 0))
        self.assertEqual(command, ['cabal', 'repl', '--enable-multi-repl', 'shapes:exe:gen-cases',
                                   'shapes:exe:shapes', 'shapes:lib:shapes', 'shapes:lib:shapes-draw'])
        self.assertEqual(len(notes), 1)
        self.assertIn('Left out shapes:test:shapes-tests', notes[0])

    def test_without_multi_repl_the_command_is_cabals_default_with_the_reason(self):
        command, notes = hg.repl_command(pathlib.Path('/p'), (3, 10, 3, 0))
        self.assertEqual(command, ['cabal', 'repl'])
        self.assertIn('has no --enable-multi-repl', notes[0])
        old_ghc = dict(PLAN, **{'compiler-id': 'ghc-9.2.8'})
        with unittest.mock.patch.object(hg, 'cabal_plan', return_value=(old_ghc, None)):
            command, notes = hg.repl_command(pathlib.Path('/p'), (3, 14, 2, 0))
        self.assertEqual(command, ['cabal', 'repl'])
        self.assertIn('ghc-9.2.8 cannot load several components', notes[0])
        with unittest.mock.patch.object(hg, 'cabal_plan', return_value=(None, 'cabal build --dry-run all failed')):
            command, notes = hg.repl_command(pathlib.Path('/p'), (3, 14, 2, 0))
        self.assertEqual(command, ['cabal', 'repl'])
        self.assertIn('--dry-run all failed', notes[0])

    def test_the_plugin_chooses_the_command_only_in_a_cabal_project_without_a_ghcid_file(self):
        with tempfile.TemporaryDirectory() as d:
            root = pathlib.Path(d)
            (root / 'cabal.project').write_text('packages: core\n')
            (root / 'core').mkdir()
            (root / 'core' / 'core.cabal').write_text('')
            (root / 'dist-newstyle').mkdir()
            (root / 'dist-newstyle' / 'stale.cabal').write_text('')
            self.assertTrue(hg.uses_own_command(root))
            self.assertEqual([str(f.relative_to(root)) for f in hg.cabal_files(root)],
                             ['cabal.project', 'core/core.cabal'])
            (root / 'stack.yaml').write_text('')
            (root / '.stack-work').mkdir()
            self.assertFalse(hg.uses_own_command(root))
            (root / '.stack-work').rmdir()
            (root / '.ghcid').write_text('--command "cabal repl core"\n')
            self.assertFalse(hg.uses_own_command(root))


class Render(unittest.TestCase):
    def test_no_message_is_all_good(self):
        self.assertEqual(hg.render({'state': 'ok', 'modules': 3, 'messages': []}, '/p'), 'All good (3 modules)')
        self.assertEqual(hg.render({'state': 'ok', 'modules': 1, 'messages': []}, '/p'), 'All good (1 module)')

    def test_errors_come_first_and_keep_ghcs_own_header(self):
        text = hg.render({'state': 'ok', 'modules': 2, 'messages': [
            {'severity': 'warning', 'file': '/p/src/A.hs', 'start': [3, 1], 'end': [3, 9],
             'message': '/p/src/A.hs:3:1: warning: [GHC-40910] [-Wunused-top-binds]\n    Defined but not used: ‘helper’'},
            {'severity': 'error', 'file': 'src/B.hs', 'start': [7, 12], 'end': [7, 15],
             'message': 'src/B.hs:7:12: error: [GHC-83865]\n    • Couldn\'t match type ‘Int’ with ‘Double’'},
        ]}, '/p')
        self.assertEqual(text.split('\n\n'), [
            '1 error, 1 warning (2 modules)',
            'src/B.hs:7:12: error: [GHC-83865]\n    • Couldn\'t match type ‘Int’ with ‘Double’',
            '/p/src/A.hs:3:1: warning: [GHC-40910] [-Wunused-top-binds]\n    Defined but not used: ‘helper’',
        ])

    def test_a_message_without_a_header_gets_one_and_paths_are_made_relative(self):
        text = hg.render({'state': 'ok', 'messages': [
            {'severity': 'error', 'file': '/p/src/C.hs', 'start': [1, 1], 'message': '\x1b[1mparse error\x1b[0m'},
        ]}, '/p')
        self.assertEqual(text, '1 error\n\nsrc/C.hs:1:1: error\nparse error')

    def test_a_long_report_is_cut_with_a_count_of_what_is_left(self):
        messages = [{'severity': 'error', 'file': 'src/A.hs', 'start': [i, 1], 'message': 'x' * 300} for i in range(1, 11)]
        messages.append({'severity': 'warning', 'file': 'src/A.hs', 'start': [99, 1], 'message': 'unused'})
        text = hg.render({'state': 'ok', 'messages': messages}, '/p', max_chars=1000)
        self.assertTrue(text.startswith('10 errors, 1 warning\n\n'))
        self.assertIn('src/A.hs:1:1: error', text)
        self.assertNotIn('src/A.hs:4:1', text)
        self.assertTrue(text.endswith('… 8 more messages not shown (7 errors, 1 warning).'))

    def test_warnings_that_do_not_all_fit_get_a_line_each(self):
        warning = ('/p/src/Shapes/Area.hs:{0}:5: warning: [GHC-62161] [-Wincomplete-patterns]\n'
                   '    Pattern match(es) are non-exhaustive\n    In a case alternative:' + ' x' * 100)
        messages = [{'severity': 'warning', 'file': '/p/src/Shapes/Area.hs', 'start': [i, 5],
                     'message': warning.format(i)} for i in range(1, 31)]
        messages.append({'severity': 'error', 'file': '/p/src/Shapes/Draw.hs', 'start': [7, 1],
                         'message': '/p/src/Shapes/Draw.hs:7:1: error: [GHC-88464]\n    Variable not in scope: outline'})
        text = hg.render({'state': 'ok', 'messages': messages}, '/p', max_chars=5000)
        blocks = text.split('\n\n')
        self.assertEqual(len(blocks), 3)
        self.assertEqual(blocks[0], '1 error, 30 warnings')
        self.assertTrue(blocks[1].startswith('/p/src/Shapes/Draw.hs:7:1: error'))
        lines = blocks[2].split('\n')
        self.assertEqual(len(lines), 30)
        self.assertEqual(lines[0], 'src/Shapes/Area.hs:1:5: warning [GHC-62161] [-Wincomplete-patterns] '
                                   'Pattern match(es) are non-exhaustive')

    def test_a_failed_load_gives_the_output(self):
        self.assertEqual(
            hg.render({'state': 'failed', 'output': 'Error: [Cabal-7125]\nunknown package: shapes-core'}, '/p'),
            'ghcid could not load the project:\nError: [Cabal-7125]\nunknown package: shapes-core\n\n' + hg.OVERRIDE)


class Check(Fake):
    def test_a_check_starts_ghcid_skips_the_pushes_and_renders_the_reply(self):
        self.give({'state': 'ok', 'modules': 2, 'messages': [
            {'severity': 'error', 'file': 'src/Shapes/Area.hs', 'start': [4, 9], 'end': [4, 20],
             'message': "src/Shapes/Area.hs:4:9: error: [GHC-88464]\n    Variable not in scope: perimeter"}]})
        self.assertEqual(self.check(), "1 error (2 modules)\n\nsrc/Shapes/Area.hs:4:9: error: [GHC-88464]\n    Variable not in scope: perimeter")
        ran = json.loads(self.args.read_text())
        self.assertEqual(ran['cwd'], str(self.project.resolve()))
        script = os.path.realpath(SCRIPT)
        self.assertEqual(ran['args'], ['--server', f'--server-socket={self.server.socket}',
                                       f'--command={sys.executable} {script} repl', '--restart=shapes.cabal',
                                       '--reload=app', '--reload=src'])
        self.assertTrue(self.server.is_running())

    def test_a_second_check_reuses_the_running_ghcid(self):
        self.give({'state': 'ok', 'modules': 2, 'messages': []})
        self.assertEqual(self.check(), 'All good (2 modules)')
        pid = self.server.pid.read_text()
        self.assertEqual(self.check(), 'All good (2 modules)')
        self.assertEqual(self.server.pid.read_text(), pid)

    def test_a_check_waits_for_a_slow_reply(self):
        os.environ['FAKE_DELAY'] = '1.5'
        self.give({'state': 'ok', 'modules': 1, 'messages': []})
        began = time.monotonic()
        self.assertEqual(self.check(), 'All good (1 module)')
        self.assertGreaterEqual(time.monotonic() - began, 1.5)

    def test_a_failed_state_gives_ghcids_output(self):
        self.give({'state': 'failed', 'output': 'cabal: Could not resolve dependencies:\n[__0] unknown package: shapes-core'})
        self.assertEqual(self.check(), 'ghcid could not load the project:\ncabal: Could not resolve dependencies:\n[__0] unknown package: shapes-core\n\n' + hg.OVERRIDE)

    def test_a_reply_that_never_comes_times_out_with_the_log(self):
        os.environ['FAKE_MODE'] = 'silent'
        with self.assertRaises(hg.Failure) as caught:
            self.check(timeout=1.5)
        self.assertIn('still loading or reloading after 1.5 s', str(caught.exception))
        self.assertIn('Loading cabal repl', str(caught.exception))

    def test_a_ghcid_without_the_request_is_named_with_the_fork_to_install(self):
        os.environ['FAKE_MODE'] = 'old'
        with self.assertRaises(hg.Failure) as caught:
            self.check()
        self.assertIn('not the fork', str(caught.exception))
        self.assertIn(hg.FORK_URL, str(caught.exception))

    def test_a_ghcid_without_the_flag_is_named_with_the_fork_to_install(self):
        os.environ['FAKE_MODE'] = 'noflag'
        with self.assertRaises(hg.Failure) as caught:
            self.check()
        self.assertIn('no --server-socket', str(caught.exception))
        self.assertIn(hg.FORK_URL, str(caught.exception))

    def test_a_missing_ghcid_says_to_install_the_fork(self):
        os.environ['GHCID'] = ''
        with unittest.mock.patch.object(hg.shutil, 'which', return_value=None):
            with self.assertRaises(hg.Failure) as caught:
                self.check()
        self.assertIn('ghcid is not installed', str(caught.exception))
        self.assertIn(hg.FORK_URL, str(caught.exception))

    def test_a_start_is_not_lost_when_a_lock_test_overlaps_it(self):
        self.give({'state': 'ok', 'modules': 1, 'messages': []})
        caller, flock = os.getpid(), fcntl.flock

        # This process keeps each lock it tests for a while, and any other tries for the lock a while
        # after it opened the file, so that the two attempts overlap whenever they can.
        def slow(fd, operation):
            if operation & fcntl.LOCK_NB and os.getpid() != caller:
                time.sleep(0.1)
            flock(fd, operation)
            if operation & fcntl.LOCK_NB and os.getpid() == caller:
                time.sleep(0.2)

        with unittest.mock.patch.object(fcntl, 'flock', slow):
            self.assertEqual(self.check(timeout=5.0), 'All good (1 module)')

    def test_a_lock_test_does_not_make_an_acquire_fail(self):
        self.server.make()
        self.server.lock.touch()
        testing, flock = threading.Event(), fcntl.flock

        def slow(fd, operation):
            flock(fd, operation)
            if operation & fcntl.LOCK_NB and threading.current_thread() is tester:
                testing.set()
                time.sleep(0.2)

        tester = threading.Thread(target=self.server.is_running)
        with unittest.mock.patch.object(fcntl, 'flock', slow):
            tester.start()
            self.assertTrue(testing.wait(5))
            fd = self.server.acquire()
            tester.join()
        self.assertIsNotNone(fd)
        self.assertTrue(self.server.is_running())
        os.close(fd)
        self.assertFalse(self.server.is_running())

    def test_a_request_with_no_server_running_fails_at_once(self):
        began = time.monotonic()
        with self.assertRaises(hg.Failure) as caught:
            hg.request(self.server, 20.0)
        self.assertLess(time.monotonic() - began, 5)
        self.assertIn('ghcid is not running', str(caught.exception))

    def test_a_stop_right_after_a_start_stops_it(self):
        hg.start(self.server, None)
        self.assertTrue(hg.stop(self.server))
        self.assertFalse(self.server.is_running())

    def test_stop_ends_ghcid_and_removes_the_socket(self):
        self.give({'state': 'ok', 'modules': 1, 'messages': []})
        self.check()
        self.assertTrue(hg.stop(self.server))
        self.assertFalse(self.server.is_running())
        self.assertFalse(self.server.socket.exists())
        self.assertEqual(json.loads(self.server.ended.read_text())['reason'], 'stopped')

    def test_ghcid_stops_once_no_registered_claude_process_runs(self):
        os.environ['HASKELL_GHCID_IDLE'] = '0'
        self.give({'state': 'ok', 'modules': 1, 'messages': []})
        sleeper = subprocess.Popen(['sleep', '30'])
        try:
            started = hg.process_of(sleeper.pid)[2]
            hg.check(self.server, (sleeper.pid, started), 20.0, hg.MAX_CHARS)
            time.sleep(hg.POLL + 1)
            self.assertTrue(self.server.is_running())
        finally:
            sleeper.kill()
            sleeper.wait()
        deadline = time.monotonic() + hg.POLL * 3
        while self.server.is_running() and time.monotonic() < deadline:
            time.sleep(0.2)
        self.assertFalse(self.server.is_running())
        self.assertEqual(json.loads(self.server.ended.read_text())['reason'], 'idle')


class Main(Fake):
    def test_the_command_prints_the_report_or_the_failure(self):
        self.give({'state': 'ok', 'modules': 2, 'messages': []})
        out, err = io.StringIO(), io.StringIO()
        with unittest.mock.patch.object(hg, 'claude_process', return_value=None):
            self.assertEqual(hg.main(['check', str(self.project / 'src')], out, err), 0)
        self.assertEqual(out.getvalue(), 'All good (2 modules)\n')
        os.environ['FAKE_MODE'] = 'old'
        hg.stop(self.server)
        out, err = io.StringIO(), io.StringIO()
        with unittest.mock.patch.object(hg, 'claude_process', return_value=None):
            self.assertEqual(hg.main(['check', str(self.project)], out, err), 1)
        self.assertIn('not the fork', err.getvalue())


if __name__ == '__main__':
    unittest.main()
