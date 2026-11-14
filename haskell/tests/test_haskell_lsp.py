"""Tests of haskell-lsp, the language server that runs one haskell-language-server per project, with a
stand-in for haskell-language-server."""

import json
import os
import pathlib
import queue
import shutil
import subprocess
import sys
import tempfile
import textwrap
import threading
import time
import unittest

SCRIPT = pathlib.Path(__file__).resolve().parent.parent / 'bin' / 'haskell-lsp'
sys.path.insert(0, str(SCRIPT.parent.parent / 'lib'))
from haskell_project import find_root  # noqa: E402

# A stand-in for haskell-language-server: it logs each message it gets to FAKE_LOG/<its root's
# name>.jsonl, and answers hover with its root, workspace/symbol with its root's name, and a file
# named Broken.hs with a cradle error and empty answers. A hover on Crash.hs makes it exit. After
# initialize it asks the client window/workDoneProgress/create.
FAKE = textwrap.dedent('''\
    import json, os, sys
    root = os.getcwd()
    log = open(os.path.join(os.environ['FAKE_LOG'], os.path.basename(root) + '.jsonl'), 'a')
    def read():
        headers = {}
        while True:
            line = sys.stdin.buffer.readline()
            if not line:
                sys.exit(0)
            line = line.strip()
            if not line:
                break
            k, _, v = line.decode().partition(':')
            headers[k.lower()] = v.strip()
        return json.loads(sys.stdin.buffer.read(int(headers['content-length'])))
    def send(m):
        body = json.dumps(m).encode()
        sys.stdout.buffer.write(b'Content-Length: %d\\r\\n\\r\\n' % len(body) + body)
        sys.stdout.buffer.flush()
    while True:
        m = read()
        log.write(json.dumps(m) + '\\n'); log.flush()
        method, id, params = m.get('method'), m.get('id'), m.get('params') or {}
        uri = (params.get('textDocument') or {}).get('uri', '')
        if method == 'initialize':
            send({'jsonrpc': '2.0', 'id': id, 'result': {'capabilities': {'hoverProvider': True}}})
            send({'jsonrpc': '2.0', 'id': 'w1', 'method': 'window/workDoneProgress/create', 'params': {'token': 't'}})
        elif method == 'textDocument/didOpen' and uri.endswith('Broken.hs'):
            send({'jsonrpc': '2.0', 'method': 'textDocument/publishDiagnostics', 'params': {'uri': uri, 'diagnostics': [
                {'source': 'cradle', 'message': 'Failed to find the module in ' + root, 'severity': 1}]}})
        elif method == 'textDocument/hover':
            if uri.endswith('Crash.hs'):
                print('crashing on purpose', file=sys.stderr, flush=True)
                sys.exit(1)
            send({'jsonrpc': '2.0', 'id': id, 'result': None if uri.endswith('Broken.hs') else {'contents': root}})
        elif method == 'workspace/symbol':
            send({'jsonrpc': '2.0', 'id': id, 'result': [{'name': os.path.basename(root)}]})
        elif method == 'shutdown':
            send({'jsonrpc': '2.0', 'id': id, 'result': None})
        elif method == 'exit':
            sys.exit(0)
        elif id is not None and method is not None:
            send({'jsonrpc': '2.0', 'id': id, 'result': None})
''')


class Client:
    """Claude Code's side of the proxy."""

    def __init__(self, command, cwd, env):
        self.proc = subprocess.Popen([sys.executable, '-I', str(SCRIPT), *command], cwd=cwd, env=env,
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.inbox = queue.Queue()
        self.next_id = 0
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        out = self.proc.stdout
        while True:
            headers = {}
            while True:
                line = out.readline()
                if not line:
                    return
                if not line.strip():
                    break
                k, _, v = line.decode().partition(':')
                headers[k.lower()] = v.strip()
            self.inbox.put(json.loads(out.read(int(headers['content-length']))))

    def send(self, message):
        body = json.dumps({'jsonrpc': '2.0', **message}).encode()
        self.proc.stdin.write(b'Content-Length: %d\r\n\r\n' % len(body) + body)
        self.proc.stdin.flush()

    def notify(self, method, params):
        self.send({'method': method, 'params': params})

    def request(self, method, params=None, timeout=10):
        self.next_id += 1
        id = self.next_id
        self.send({'id': id, 'method': method, 'params': params or {}})
        return self.wait(lambda m: m.get('id') == id and 'method' not in m, timeout)

    def wait(self, test, timeout=10):
        deadline = time.monotonic() + timeout
        kept = []
        try:
            while True:
                m = self.inbox.get(timeout=max(0.01, deadline - time.monotonic()))
                if test(m):
                    return m
                kept.append(m)
        except queue.Empty:
            raise AssertionError(f'no such message; got {kept}') from None
        finally:
            for m in kept:
                self.inbox.put(m)


class Proxy(unittest.TestCase):
    def setUp(self):
        self.tmp = pathlib.Path(tempfile.mkdtemp(prefix='hl-')).resolve()
        self.log = self.tmp / 'log'
        self.log.mkdir()
        # Two projects side by side, as a project and its clone: shapes and shapes-clone.
        for name in ('shapes', 'shapes-clone'):
            (self.tmp / name / 'src').mkdir(parents=True)
            (self.tmp / name / 'cabal.project').write_text('packages: .\n')
        fake = self.tmp / 'fake-hls'
        fake.write_text(FAKE)
        env = dict(os.environ, FAKE_LOG=str(self.log), HASKELL_LSP_IDLE=os.environ.get('IDLE', '600'))
        self.env = env
        self.client = None

    def start(self, idle='600'):
        self.env['HASKELL_LSP_IDLE'] = idle
        self.client = Client([sys.executable, str(self.tmp / 'fake-hls')], self.tmp / 'shapes', self.env)
        answer = self.client.request('initialize', {
            'processId': None, 'rootUri': (self.tmp / 'shapes').as_uri(),
            'capabilities': {'general': {'positionEncodings': ['utf-8', 'utf-16']}}})
        self.client.notify('initialized', {})
        return answer

    def tearDown(self):
        if self.client:
            proc = self.client.proc
            if proc.poll() is None:
                proc.kill()
                proc.wait()
            for f in (proc.stdin, proc.stdout, proc.stderr):
                f.close()
        subprocess.run(['rm', '-rf', str(self.tmp)], check=False)

    def uri(self, project, file):
        return (self.tmp / project / 'src' / file).as_uri()

    def open(self, project, file, text='module A where\n'):
        self.client.notify('textDocument/didOpen', {'textDocument': {
            'uri': self.uri(project, file), 'languageId': 'haskell', 'version': 1, 'text': text}})

    def hover(self, project, file):
        return self.client.request('textDocument/hover', {
            'textDocument': {'uri': self.uri(project, file)}, 'position': {'line': 0, 'character': 0}})

    def logged(self, project):
        path = self.log / f'{project}.jsonl'
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def test_each_project_gets_a_server_rooted_at_it(self):
        answer = self.start()
        self.assertTrue(answer['result']['capabilities']['hoverProvider'])
        self.assertEqual(self.logged('shapes'), [])  # No server until a file is opened.
        self.open('shapes', 'Area.hs')
        self.open('shapes-clone', 'Area.hs')
        self.assertEqual(self.hover('shapes', 'Area.hs')['result'], {'contents': str(self.tmp / 'shapes')})
        self.assertEqual(self.hover('shapes-clone', 'Area.hs')['result'], {'contents': str(self.tmp / 'shapes-clone')})
        init = self.logged('shapes-clone')[0]
        self.assertEqual(init['method'], 'initialize')
        self.assertEqual(init['params']['rootUri'], (self.tmp / 'shapes-clone').as_uri())
        self.assertEqual(init['params']['processId'], self.client.proc.pid)
        self.assertNotIn('positionEncodings', init['params']['capabilities']['general'])
        methods = [m.get('method') for m in self.logged('shapes-clone')]
        self.assertEqual(methods[:3], ['initialize', 'initialized', 'textDocument/didOpen'])

    def test_workspace_symbols_come_from_every_running_server(self):
        self.start()
        self.open('shapes', 'Area.hs')
        self.open('shapes-clone', 'Area.hs')
        self.hover('shapes', 'Area.hs')
        self.hover('shapes-clone', 'Area.hs')
        answer = self.client.request('workspace/symbol', {'query': ''})
        self.assertEqual(sorted(s['name'] for s in answer['result']), ['shapes', 'shapes-clone'])

    def test_a_file_its_server_could_not_load_gets_the_load_error(self):
        self.start()
        self.open('shapes-clone', 'Broken.hs')
        answer = self.hover('shapes-clone', 'Broken.hs')
        self.assertIn('could not load this file', answer['error']['message'])
        self.assertIn('Failed to find the module', answer['error']['message'])

    def test_a_servers_request_goes_to_claude_code_and_its_answer_back(self):
        self.start()
        self.open('shapes', 'Area.hs')
        asked = self.client.wait(lambda m: m.get('method') == 'window/workDoneProgress/create')
        self.client.send({'id': asked['id'], 'result': None})
        self.hover('shapes', 'Area.hs')
        self.assertIn({'jsonrpc': '2.0', 'id': 'w1', 'result': None}, self.logged('shapes'))

    def test_an_idle_server_stops_and_comes_back_with_the_open_files(self):
        self.start(idle='1')
        self.open('shapes', 'Area.hs', 'module Area where\n')
        self.client.notify('textDocument/didChange', {'textDocument': {'uri': self.uri('shapes', 'Area.hs'), 'version': 2},
                                                      'contentChanges': [{'text': 'module Area where\nx = 1\n'}]})
        self.hover('shapes', 'Area.hs')
        deadline = time.monotonic() + 10
        while 'exit' not in [m.get('method') for m in self.logged('shapes')] and time.monotonic() < deadline:
            time.sleep(0.1)
        self.assertIn('exit', [m.get('method') for m in self.logged('shapes')])
        self.assertEqual(self.hover('shapes', 'Area.hs')['result'], {'contents': str(self.tmp / 'shapes')})
        after = self.logged('shapes')
        second = [i for i, m in enumerate(after) if m.get('method') == 'initialize'][1]
        reopened = after[second + 2]
        self.assertEqual(reopened['method'], 'textDocument/didOpen')
        self.assertEqual(reopened['params']['textDocument']['text'], 'module Area where\nx = 1\n')
        self.assertEqual(reopened['params']['textDocument']['version'], 2)

    def test_a_server_that_exits_fails_its_request_with_its_output(self):
        self.start()
        self.open('shapes', 'Crash.hs')
        answer = self.hover('shapes', 'Crash.hs')
        self.assertIn('exited', answer['error']['message'])
        self.assertIn('crashing on purpose', answer['error']['message'])

    def test_a_request_that_names_no_file_is_refused(self):
        self.start()
        answer = self.client.request('workspace/executeCommand', {'command': 'x'})
        self.assertEqual(answer['error']['code'], -32601)

    def test_shutdown_and_exit_end_the_proxy_and_its_servers(self):
        self.start()
        self.open('shapes', 'Area.hs')
        self.hover('shapes', 'Area.hs')
        self.assertIsNone(self.client.request('shutdown')['result'])
        self.client.notify('exit', None)
        self.assertEqual(self.client.proc.wait(timeout=15), 0)
        self.assertEqual(self.logged('shapes')[-1]['method'], 'exit')


@unittest.skipUnless(shutil.which('haskell-language-server-wrapper'), 'haskell-language-server is not installed')
class Live(unittest.TestCase):
    """With haskell-language-server itself: the session in one project, a question about a file of
    its sibling, which HLS rooted at the session's project answers with nothing."""

    def test_a_sibling_projects_file_gets_symbols_and_hover(self):
        tmp = pathlib.Path(tempfile.mkdtemp(prefix='hl-live-')).resolve()
        client = None
        try:
            for name in ('shapes', 'shapes-clone'):
                project = tmp / name
                (project / 'src').mkdir(parents=True)
                (project / 'cabal.project').write_text('packages: .\n')
                (project / 'shapes.cabal').write_text(textwrap.dedent('''\
                    cabal-version: 3.0
                    name: shapes
                    version: 0.1
                    library
                      exposed-modules: Shapes
                      hs-source-dirs: src
                      build-depends: base
                      default-language: Haskell2010
                '''))
                (project / 'src' / 'Shapes.hs').write_text(
                    'module Shapes where\n\narea :: Double -> Double\narea r = pi * r * r\n')
            client = Client(['haskell-language-server-wrapper', '--lsp'], tmp / 'shapes', dict(os.environ))
            client.request('initialize', {'processId': None, 'rootUri': (tmp / 'shapes').as_uri(), 'capabilities': {}})
            client.notify('initialized', {})
            uri = (tmp / 'shapes-clone' / 'src' / 'Shapes.hs').as_uri()
            client.notify('textDocument/didOpen', {'textDocument': {
                'uri': uri, 'languageId': 'haskell', 'version': 1,
                'text': (tmp / 'shapes-clone' / 'src' / 'Shapes.hs').read_text()}})
            symbols = client.request('textDocument/documentSymbol', {'textDocument': {'uri': uri}}, timeout=300)
            self.assertIn('area', json.dumps(symbols.get('result')))
            hover = client.request('textDocument/hover', {'textDocument': {'uri': uri},
                                                          'position': {'line': 3, 'character': 0}}, timeout=60)
            self.assertIn('Double', json.dumps(hover.get('result')))
            client.request('shutdown', timeout=30)
            client.notify('exit', None)
            self.assertEqual(client.proc.wait(timeout=30), 0)
        finally:
            if client:
                if client.proc.poll() is None:
                    client.proc.kill()
                    client.proc.wait()
                for f in (client.proc.stdin, client.proc.stdout, client.proc.stderr):
                    f.close()
            subprocess.run(['rm', '-rf', str(tmp)], check=False)


class Root(unittest.TestCase):
    def test_a_package_inside_a_project_belongs_to_the_project(self):
        with tempfile.TemporaryDirectory() as d:
            root = pathlib.Path(d).resolve()
            (root / 'kernel').mkdir()
            (root / 'cabal.project').write_text('packages: . kernel\n')
            (root / 'kernel' / 'kernel.cabal').write_text('')
            (root / 'kernel' / 'Kernel.hs').write_text('')
            self.assertEqual(find_root(root / 'kernel' / 'Kernel.hs'), root)

    def test_a_package_alone_is_its_own_root(self):
        with tempfile.TemporaryDirectory() as d:
            root = pathlib.Path(d).resolve()
            (root / 'src').mkdir()
            (root / 'shapes.cabal').write_text('')
            self.assertEqual(find_root(root / 'src' / 'A.hs'), root)


if __name__ == '__main__':
    unittest.main()
