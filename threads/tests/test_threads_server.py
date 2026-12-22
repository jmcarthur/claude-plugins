"""Tests of the threads-server command, on scratch Claude Code folders with invented sessions."""
import argparse
import base64
import contextlib
import errno
import fcntl
import hashlib
import http.server
import importlib.machinery
import importlib.util
import io
import json
import os
import pathlib
import re
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import unittest.mock
import urllib.error
import urllib.parse
import urllib.request

sys.dont_write_bytecode = True

SCRIPT = pathlib.Path(__file__).resolve().parent.parent / 'bin' / 'threads-server'

_loader = importlib.machinery.SourceFileLoader('threads_server', str(SCRIPT))
_spec = importlib.util.spec_from_loader('threads_server', _loader)
ts = importlib.util.module_from_spec(_spec)
_loader.exec_module(ts)

A, B, C = 'a1b2c3d4-e5f6-4000-8000-000000000001', '3f2a9c1e-7b4d-4000-8000-000000000002', '9e8d7c6b-5a4f-4000-8000-000000000003'
D = '7c1e4b2a-9d3f-4000-8000-000000000004'


def thread(id, status='open', events=()):
    return {'id': id, 'title': f'Thread {id}', 'summary': '', 'status': status, 'events': list(events)}


def event(kind, at, **more):
    return {'kind': 'event', 'event': kind, 'at': at, 'id': at, **more}


def book(*threads, questions=(), messages=()):
    return {'threads': list(threads), 'messages': list(messages), 'questions': list(questions), 'nextQuestion': 1, 'turn': {'n': 1}}


def question(id, thread, status='open', **more):
    return {'id': id, 'thread': thread, 'status': status, 'text': 'Which one?', **more}


def reply(id, at, threads, **more):
    return {'id': id, 'kind': 'reply', 'text': 'Done.', 'at': at, 'threads': threads, 'home': threads, **more}


def process_now():
    found = ts.process_of(os.getpid())
    return os.getpid(), found[2]


class Folder(unittest.TestCase):
    def setUp(self):
        self.claude = pathlib.Path(self.enterContext(tempfile.TemporaryDirectory()))
        for d in ('plugins/store', 'sessions', 'projects/-scratch-app'):
            (self.claude / d).mkdir(parents=True)

    def store(self, name, books, **more):
        data = {'sessions': {s: 1000 + i for i, s in enumerate(books)}, **{f'book:{s}': b for s, b in books.items()}, **more}
        (self.claude / 'plugins' / 'store' / name).write_text(json.dumps(data))
        self.transcribed(*books)

    def transcribed(self, *sessions):
        """Gives each session a transcript, empty, where it has none: an ended session without one is not listed."""
        for s in sessions:
            path = self.claude / 'projects' / '-scratch-app' / f'{s}.jsonl'
            if not path.exists():
                path.write_text('')

    def transcript(self, session, *rows):
        (self.claude / 'projects' / '-scratch-app' / f'{session}.jsonl').write_text(''.join(json.dumps(r) + '\n' for r in rows))

    def process(self, session, **more):
        pid, start = process_now()
        (self.claude / 'sessions' / f'{pid}.json').write_text(json.dumps({'pid': pid, 'procStart': start, 'sessionId': session, **more}))


class Derived(unittest.TestCase):
    def test_a_question_waits_on_the_user_unless_its_answer_was_sent(self):
        b = book(questions=[question('q1', 'db'), question('q2', 'db', sent=1), question('q3', 'db', status='answered')])
        self.assertEqual(ts.waiting_count(b), 1)

    def test_a_question_on_hold_waits_on_nobody(self):
        b = book(questions=[question('q1', 'db'), question('q2', 'db', hold={'reason': 'Until the build is green', 'at': 5})])
        self.assertEqual(ts.waiting_count(b), 1)

    def test_a_thread_is_unread_by_the_plugins_rule(self):
        read = event('asked', 5, question='q1', read=True)
        b = book(
            thread('seen', events=[event('opened', 1), read]),
            thread('news', events=[event('opened', 1), event('asked', 6, question='q2')]),
            thread('replied', events=[event('opened', 1)]),
            thread('mine', events=[]),
            messages=[reply(10, 7, ['replied']), {'id': 11, 'kind': 'prompt', 'text': 'Go', 'at': 8, 'threads': ['mine'], 'home': ['mine']}],
        )
        self.assertEqual(ts.unread_threads(b), 2)
        b['messages'][0]['read'] = True
        self.assertEqual(ts.unread_threads(b), 1)

    def test_an_event_is_read_once_a_later_reply_in_its_thread_is(self):
        b = book(thread('t', events=[event('asked', 5, question='q1')]), messages=[reply(10, 7, ['t'], read=True)])
        self.assertEqual(ts.unread_threads(b), 0)

    def test_a_book_that_keeps_entries_in_its_threads_reads_too(self):
        old = {'id': 'old', 'title': 'Old', 'status': 'open', 'entries': [{'kind': 'reply', 'text': 'x', 'at': 3}]}
        self.assertEqual(ts.unread_threads({'threads': [old]}), 1)


def assistant(uuid, *blocks):
    return {'type': 'assistant', 'uuid': uuid, 'timestamp': '2030-01-01T00:00:00Z', 'message': {'role': 'assistant', 'content': list(blocks)}}


def user(content, **more):
    return {'type': 'user', 'message': {'role': 'user', 'content': content}, **more}


class Verbs(unittest.TestCase):
    def test_verbs_come_in_the_order_of_first_use_across_threads_and_include_outcomes(self):
        b = book(
            thread('a', events=[event('status', 5, detail='Testing the fix.'), event('status', 9, detail='waiting on q1')]),
            thread('b', status='closed', events=[event('status', 3, detail='Reading docs'), event('closed', 7, detail="Merged in #2")]),
        )
        self.assertEqual(ts.verbs_of(b), ['reading', 'testing', 'merged', 'waiting'])

    def test_a_status_with_no_event_counts_after_the_events_and_a_status_without_a_word_is_skipped(self):
        b = book(thread('a', events=[event('status', 2, detail='Drafting')]) | {'state': 'Polishing'}, thread('b', events=[event('status', 4, detail='3 tests left')]))
        self.assertEqual(ts.verbs_of(b), ['drafting', 'polishing'])
        self.assertEqual(ts.verbs_of({'threads': [{'id': 'old', 'entries': []}]}), [])


class Transcript(unittest.TestCase):
    def rows(self, *lines):
        with tempfile.TemporaryDirectory() as d:
            path = pathlib.Path(d) / 's.jsonl'
            path.write_text(''.join((l if isinstance(l, str) else json.dumps(l)) + '\n' for l in lines))
            return ts.transcript_rows(path)

    def test_it_draws_prompts_replies_tool_runs_and_notices_in_order(self):
        rows = self.rows(
            {'type': 'ai-title', 'aiTitle': 'x'},
            user('Fix it', origin={'kind': 'human'}),
            user('plain'),
            assistant('u1', {'type': 'thinking', 'thinking': ''}, {'type': 'text', 'text': '[[main]] On it.'}),
            assistant('u2', {'type': 'tool_use', 'id': 't1', 'name': 'Bash', 'input': {'command': 'ls  -l\n/tmp', 'description': ''}}),
            assistant('u3', {'type': 'tool_use', 'id': 't2', 'name': 'Read', 'input': {'file_path': '/scratch/a.py'}}),
            user([{'type': 'tool_result', 'tool_use_id': 't1', 'content': 'x' * 100000, 'is_error': True}, {'type': 'tool_result', 'tool_use_id': 't2', 'content': 'ok'}]),
            user('<task-notification>done ' + 'y' * 1000, origin={'kind': 'task-notification'}),
            {'type': 'attachment', 'attachment': {'type': 'task_status', 'description': 'Serve docs', 'status': 'running'}},
            user('meta', isMeta=True),
            assistant('side', {'type': 'text', 'text': 'hidden'}) | {'isSidechain': True},
            'not json',
        )
        self.assertEqual([(r['n'], r['kind']) for r in rows], [(1, 'prompt'), (2, 'prompt'), (3, 'text'), (4, 'tool'), (5, 'tool'), (6, 'notice'), (7, 'notice')])
        self.assertEqual((rows[0]['text'], rows[0]['origin'], 'origin' in rows[1]), ('Fix it', 'human', False))
        self.assertEqual((rows[2]['uuid'], rows[2]['text'], rows[2]['at']), ('u1', '[[main]] On it.', '2030-01-01T00:00:00Z'))
        self.assertEqual((rows[3]['name'], rows[3]['summary'], rows[3]['error']), ('Bash', 'ls -l /tmp', True))
        self.assertEqual((rows[4]['summary'], rows[4]['error']), ('/scratch/a.py', False))
        self.assertTrue(rows[5]['text'].startswith('<task-notification>done') and len(rows[5]['text']) <= ts.NOTICE_MAX + 1)
        self.assertEqual(rows[6]['text'], 'Serve docs: running')
        self.assertNotIn('content', json.dumps(rows), 'a tool result is left out')

    def test_a_compaction_is_one_row_and_keeps_the_whole_text_it_left_in_context(self):
        summary = 'This session is being continued.\n\n' + 'Summary line.\n' * 5000
        handoff = '\n  [notes] Your context was replaced by a handoff.\n\n# Handoff\n\n- Next: ship it.'
        lines = [
            user('before'),
            {'type': 'system', 'subtype': 'compact_boundary', 'timestamp': '2030-01-01T01:00:00Z', 'compactMetadata': {'trigger': 'auto', 'preTokens': 9}},
            user('<local-command-caveat>meta</local-command-caveat>', isMeta=True),
            user(summary, isCompactSummary=True, isVisibleInTranscriptOnly=True),
            assistant('u1', {'type': 'text', 'text': 'after'}),
            {'type': 'system', 'subtype': 'compact_boundary', 'timestamp': '2030-01-01T02:00:00Z', 'compactMetadata': {'trigger': 'manual'}},
            user([{'type': 'text', 'text': handoff}]),
            user('typed next'),
            # A boundary whose text never comes: Claude's reply ends the wait.
            {'type': 'system', 'subtype': 'compact_boundary', 'compactMetadata': {}},
            assistant('u2', {'type': 'text', 'text': 'reply'}),
            user('a prompt, not a compaction'),
        ]
        with tempfile.TemporaryDirectory() as d:
            path = pathlib.Path(d) / 's.jsonl'
            path.write_text(''.join(json.dumps(l) + '\n' for l in lines))
            kept = ts.TranscriptRows()
            rows = kept.update(path)
        self.assertEqual([(r['n'], r['kind']) for r in rows], [(1, 'prompt'), (2, 'compaction'), (3, 'text'), (4, 'compaction'), (5, 'prompt'), (6, 'compaction'), (7, 'text'), (8, 'prompt')])
        self.assertEqual((rows[1]['trigger'], rows[1]['at'], rows[1]['summary']), ('auto', '2030-01-01T01:00:00Z', 'This session is being continued.'))
        self.assertEqual((rows[3]['trigger'], rows[3]['summary']), ('manual', '[notes] Your context was replaced by a handoff.'))
        self.assertEqual((rows[5]['trigger'], rows[5]['summary']), (None, ''))
        self.assertEqual(kept.texts, {2: summary, 4: handoff}, 'the whole text, unclipped')
        self.assertNotIn('Summary line', json.dumps(rows), 'the rows stay small')
        self.assertEqual([r['n'] for r in kept.compactions()], [2, 4, 6])

    def test_a_summary_with_no_boundary_before_it_is_still_a_compaction(self):
        rows = self.rows(user('This session is being continued.', isCompactSummary=True))
        self.assertEqual([(r['kind'], r['trigger'], r['summary']) for r in rows], [('compaction', None, 'This session is being continued.')])

    def test_a_narration_is_drawn_as_claudes_text_and_other_thinking_is_not(self):
        def signed(kind):
            head = b'\x08\x04\x12\x40\x0a\x11\x08\x24\x18\x02\x38\x01\x42' + bytes([len(kind)]) + kind.encode() + b'\x12\x0cABCDEFGHIJKLMNOPQRSTUVWXYZ'
            return base64.b64encode(head).decode()
        rows = self.rows(
            assistant('u1', {'type': 'thinking', 'thinking': 'Weighing it.', 'signature': signed('thinking')}),
            assistant('u2', {'type': 'thinking', 'thinking': ' The tests pass. ', 'signature': signed('narration')}),
            assistant('u3', {'type': 'thinking', 'thinking': 'No signature.'}),
        )
        self.assertEqual([(r['kind'], r['uuid'], r['text']) for r in rows], [('text', 'u2', 'The tests pass.')])

    def test_a_missing_transcript_has_no_rows(self):
        self.assertEqual(ts.transcript_rows('/nonexistent/none.jsonl'), [])

    def test_rows_kept_between_reads_match_a_whole_read_and_a_line_still_being_written_waits(self):
        lines = [user('one'), assistant('u1', {'type': 'tool_use', 'id': 't1', 'name': 'Bash', 'input': {'command': 'ls'}}),
                 user([{'type': 'tool_result', 'tool_use_id': 't1', 'content': 'no', 'is_error': True}]),
                 assistant('u2', {'type': 'text', 'text': 'two \u2028 lines'}), user('three')]
        with tempfile.TemporaryDirectory() as d:
            path = pathlib.Path(d) / 's.jsonl'
            kept = ts.TranscriptRows()
            path.write_text(json.dumps(lines[0]) + '\n' + json.dumps(lines[1]) + '\n')
            self.assertEqual([r['n'] for r in kept.update(path)], [1, 2])
            # Half a line: it counts once it ends.
            whole = ''.join(json.dumps(l) + '\n' for l in lines)
            path.write_text(whole[:-10])
            before = kept.offset
            self.assertEqual(len(kept.update(path)), 3)
            self.assertLess(kept.offset, len(whole.encode()))
            self.assertGreater(kept.offset, before)
            path.write_text(whole)
            self.assertEqual(kept.update(path), ts.transcript_rows(path))
            self.assertTrue(kept.rows[1]['error'], 'a later result marks its earlier tool run')
            # A file that shrank, or another file in its place, is read anew.
            path.write_text(json.dumps(user('fresh')) + '\n')
            self.assertEqual([r['text'] for r in kept.update(path)], ['fresh'])
            other = pathlib.Path(d) / 'o.jsonl'
            other.write_text(''.join(json.dumps(user(f'new {i}')) + '\n' for i in range(3)))
            other.replace(path)
            self.assertEqual([r['text'] for r in kept.update(path)], ['new 0', 'new 1', 'new 2'])


class Web(Folder):
    def serve(self):
        web = ts.Web(0, self.claude, self.claude / 'threads-dir')
        threading.Thread(target=web.serve_forever, kwargs={'poll_interval': 0.05}, daemon=True).start()
        self.addCleanup(web.server_close)
        self.addCleanup(web.shutdown)
        return web, f'http://127.0.0.1:{web.server_address[1]}'

    def get(self, url, host=None):
        request = urllib.request.Request(url, headers={'Host': host} if host else {})
        try:
            with urllib.request.urlopen(request, timeout=5) as r:
                body = r.read()
                return r.status, json.loads(body) if r.headers['Content-Type'] == 'application/json' else body.decode()
        except urllib.error.HTTPError as e:
            e.close()
            return e.code, None

    def test_the_rootcause_ui_is_passed_on_to_its_server_with_the_path_it_is_served_under(self):
        seen = []

        class Rootcause(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                seen.append((self.path, self.headers.get('Host'), self.headers.get('X-Forwarded-Prefix')))
                if self.path == '/events':
                    self.send_response(200)
                    self.send_header('Content-Type', 'text/event-stream')
                    self.end_headers()
                    self.wfile.write(b'data: rc-20260301-0a0b0c.json\n\n')
                    self.wfile.flush()
                    return
                body = b'<html lang="en">page</html>'
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        rootcause = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Rootcause)
        threading.Thread(target=rootcause.serve_forever, kwargs={'poll_interval': 0.05}, daemon=True).start()
        self.addCleanup(rootcause.server_close)
        self.addCleanup(rootcause.shutdown)
        port = rootcause.server_address[1]
        web, base = self.serve()
        with unittest.mock.patch.dict(os.environ, {'ROOTCAUSE_PORT': str(port)}):
            self.assertEqual(self.get(f'{base}/rootcause/a/rc-20260301-0a0b0c?step=1'), (200, '<html lang="en">page</html>'))
            self.assertEqual(seen[-1], ('/a/rc-20260301-0a0b0c?step=1', f'127.0.0.1:{port}', '/rootcause'))
            with urllib.request.urlopen(f'{base}/rootcause/events', timeout=5) as r:
                self.assertEqual(r.headers['Content-Type'], 'text/event-stream')
                self.assertEqual(r.readline(), b'data: rc-20260301-0a0b0c.json\n')
            # Only the server's own host names reach it.
            self.assertEqual(self.get(f'{base}/rootcause/', host='evil.example')[0], 403)
        rootcause.shutdown()
        rootcause.server_close()
        with unittest.mock.patch.dict(os.environ, {'ROOTCAUSE_PORT': str(port)}):
            status, _ = self.get(f'{base}/rootcause/')
            self.assertEqual(status, 502)

    def fill(self):
        # D's book holds only the thread for the session as a whole that a book could start with, which
        # Claude never gave a status.
        self.store('threads_one-111.json', {A: book(thread('parser'), questions=[question('q1', 'parser')]), B: book(),
                                            D: book(thread('main'))})
        self.store('threads_two-222.json', {C: book(thread('docs', events=[event('asked', 5, question='q1')]))})
        self.transcript(A, {'type': 'ai-title', 'aiTitle': 'Fix the parser'}, {'type': 'user', 'cwd': '/scratch/app'})
        self.process(A, nameSource='user', name='parser work')

    def test_a_row_names_the_questions_that_wait_in_plain_words(self):
        self.store('threads_one-111.json', {A: book(thread('beds'), questions=[
            question('q1', 'beds', text='Plant **peas** in\n`bed 2`, as [[beds]] says?'), question('q2', 'beds', status='answered'),
            question('q3', 'beds', hold='until the soil test'), question('q4', 'beds', sent=5)])})
        self.process(A)
        _, base = self.serve()
        row = self.get(f'{base}/api/sessions')[1][0]
        self.assertEqual((row['waiting'], row['waitingOn']), (1, [{'id': 'q1', 'thread': 'beds', 'text': 'Plant peas in bed 2, as beds says?'}]))

    def test_it_lists_every_session_with_threads_and_every_running_one_across_store_files(self):
        self.fill()
        web, base = self.serve()
        status, rows = self.get(f'{base}/api/sessions')
        self.assertEqual(status, 200)
        by = {r['session']: r for r in rows}
        self.assertEqual(set(by), {A, C}, 'a session with no thread, or only a main with no status, is not listed')
        self.assertEqual((by[A]['name'], by[A]['cwd'], by[A]['running'], by[A]['waiting'], by[A]['unread']), ('parser work', '/scratch/app', True, 1, 0))
        self.assertEqual((by[C]['name'], by[C]['cwd'], by[C]['running'], by[C]['waiting'], by[C]['unread']), ('9e8d7c6b', None, False, 0, 1))
        self.assertEqual([r['session'] for r in rows], [C, A], 'newest write first')
        self.assertEqual((by[A]['waitingOn'], by[C]['waitingOn']), ([{'id': 'q1', 'thread': 'parser', 'text': 'Which one?'}], []))
        # Running, a session with no thread is listed too.
        self.process(B)
        self.assertEqual({r['session'] for r in self.get(f'{base}/api/sessions')[1]}, {A, B, C})

    def test_a_session_that_just_started_is_listed_before_it_has_a_book_and_leaves_when_it_ends(self):
        self.fill()
        E = '7c1e4b2a-9d3f-4000-8000-000000000005'
        entry = {'cwd': '/scratch/photos', 'startedAt': 5000, 'entrypoint': 'cli'}
        web, base = self.serve()
        listed = lambda: {r['session']: r for r in self.get(f'{base}/api/sessions')[1]}
        # A session whose hooks have not noted their version may not have the plugin.
        self.process(E, **entry)
        self.assertNotIn(E, listed())
        with urllib.request.urlopen(f'{base}/events', timeout=5) as r:
            r.readline(), r.readline()
            self.store('threads_three-333.json', {}, **{f'version:{E}': '0.9.0', f'models:{E}': True})
            self.assertEqual(set(self.change(r)), {E})
            row = listed()[E]
            self.assertEqual((row['name'], row['cwd'], row['running'], row['threads'], row['waiting'], row['unread'], row['updated'], row['models']),
                             ('7c1e4b2a', '/scratch/photos', True, 0, 0, 0, 5000, True))
            # Its page opens, and what the person writes there waits for it.
            self.assertEqual(self.get(f'{base}/api/s/{E}')[1]['book']['threads'], [])
            self.assertEqual(self.post(f'{base}/s/{E}/messages', {'text': 'Sort the photos'})[0], 200)
            self.assertEqual(set(self.change(r)), {E})
            # After /clear the process goes on under another session, from sessionSince.
            self.process(E, **entry, sessionSince=9000)
            self.assertEqual(listed()[E]['updated'], 9000)
            # Nobody types into a headless process.
            self.process(E, **{**entry, 'entrypoint': 'sdk-cli'})
            self.assertNotIn(E, listed())
            self.process(E, **entry)
            self.assertIn(E, listed())
            (self.claude / 'sessions' / f'{os.getpid()}.json').unlink()
            self.assertNotIn(E, listed())
        self.assertEqual(self.get(f'{base}/api/s/{E}')[0], 404)

    def test_an_ended_session_whose_transcript_is_gone_is_not_listed(self):
        self.fill()
        (self.claude / 'projects' / '-scratch-app' / f'{C}.jsonl').unlink()
        web, base = self.serve()
        self.assertEqual({r['session'] for r in self.get(f'{base}/api/sessions')[1]}, {A})
        # Running, it is listed though its transcript is gone.
        (self.claude / 'projects' / '-scratch-app' / f'{A}.jsonl').unlink()
        web.transcribed_at = (0.0, None)
        self.assertEqual({r['session'] for r in self.get(f'{base}/api/sessions')[1]}, {A})

    def test_a_name_falls_back_from_the_users_to_the_title_to_the_short_id(self):
        self.fill()
        self.transcript(C, {'type': 'ai-title', 'aiTitle': 'Write docs'}, {'type': 'agent-name', 'agentName': 'docs-run'})
        web, base = self.serve()
        names = {r['session']: r['name'] for r in self.get(f'{base}/api/sessions')[1]}
        self.assertEqual(names, {A: 'parser work', C: 'docs-run'})
        (self.claude / 'projects' / '-scratch-app' / f'{C}.jsonl').write_text(json.dumps({'type': 'ai-title', 'aiTitle': 'Write docs'}) + '\n')
        self.assertEqual({r['session']: r['name'] for r in self.get(f'{base}/api/sessions')[1]}[C], 'Write docs')

    def test_a_dead_process_does_not_count_as_running(self):
        self.fill()
        pid, _ = process_now()
        (self.claude / 'sessions' / f'{pid}.json').write_text(json.dumps({'pid': pid, 'procStart': 'not the start', 'sessionId': A}))
        web, base = self.serve()
        self.assertFalse(self.get(f'{base}/api/sessions')[1][1]['running'])

    def test_a_session_is_working_while_its_turn_runs_in_a_live_process(self):
        self.store('threads_one-111.json', {A: book(thread('parser')), C: book(thread('docs'))}, **{f'working:{A}': True, f'working:{C}': True})
        self.process(A)
        web, base = self.serve()
        by = {r['session']: r for r in self.get(f'{base}/api/sessions')[1]}
        # C says its turn runs, but no process runs it: it died mid-turn.
        self.assertEqual((by[A]['working'], by[C]['working']), (True, False))
        self.store('threads_one-111.json', {A: book(thread('parser'))}, **{f'working:{A}': False})
        by = {r['session']: r for r in self.get(f'{base}/api/sessions')[1]}
        self.assertFalse(by[A]['working'])

    def test_a_running_session_serves_the_background_work_its_last_turn_left(self):
        work = [{'type': 'subagent', 'description': 'Review the parser'}, {'type': 'shell', 'description': 'npm test'}, 'junk', {'description': 'no type'}]
        self.store('threads_one-111.json', {A: book(thread('parser')), C: book(thread('docs'))}, **{f'background:{A}': work, f'background:{C}': work})
        self.process(A)
        web, base = self.serve()
        by = {r['session']: r for r in self.get(f'{base}/api/sessions')[1]}
        self.assertEqual(by[A]['background'], work[:2])
        self.assertEqual(by[C]['background'], [], 'no process runs C, so nothing of it runs')

    def test_a_session_names_the_version_its_hooks_loaded_and_whether_a_reload_would_bring_it_up(self):
        E = '7c1e4b2a-9d3f-4000-8000-000000000005'
        self.store('threads_one-111.json', {A: book(thread('parser')), C: book(thread('docs')), E: book(thread('tests'))},
                   **{f'version:{A}': '0.9.0', f'version:{C}': '0.9.0', f'version:{E}': 'not a version'})
        self.process(A)
        web, base = self.serve()
        web.version = '0.10.0'
        by = {r['session']: r for r in self.get(f'{base}/api/sessions')[1]}
        self.assertEqual((by[A]['version'], by[A]['behind']), ('0.9.0', True))
        self.assertEqual((by[C]['version'], by[C]['behind']), ('0.9.0', False), 'no process runs C, so nothing of it can reload')
        self.assertEqual((by[E]['version'], by[E]['behind']), (None, False))
        web.version = '0.9.0'
        self.assertFalse(self.get(f'{base}/api/s/{A}')[1]['behind'])

    def test_a_session_is_behind_when_another_plugin_of_its_marketplace_has_a_newer_version_on_disk(self):
        on_disk = {'threads': '0.9.0', 'linter': '1.3.0', 'notes': '2.0.0'}
        self.enterContext(unittest.mock.patch.object(ts, 'marketplace_versions', lambda top=None: on_disk))
        self.store('threads_one-111.json', {A: book(thread('parser')), C: book(thread('docs'))},
                   **{f'version:{A}': '0.9.0', f'plugins:{A}': {'threads': '0.9.0', 'linter': '1.2.0', 'notes': '2.0.0', 'gone': '0.1.0'},
                      f'version:{C}': '0.9.0', f'plugins:{C}': {'linter': '1.2.0'}, f'reloads:{A}': True})
        self.process(A)
        web, base = self.serve()
        web.version = '0.9.0'
        by = {r['session']: r for r in self.get(f'{base}/api/sessions')[1]}
        self.assertEqual((by[A]['behind'], by[A]['versionBehind'], by[A]['behindPlugins']), (True, False, ['linter']))
        self.assertEqual((by[C]['behind'], by[C]['behindPlugins']), (False, []), 'no process runs C, so nothing of it can reload')
        web.version = '0.10.0'
        found = self.get(f'{base}/api/s/{A}')[1]
        self.assertEqual((found['versionBehind'], found['behindPlugins']), (True, ['threads', 'linter']))
        on_disk['linter'] = '1.2.0'
        web.version = '0.9.0'
        self.assertEqual(self.get(f'{base}/api/s/{A}')[1]['behind'], False)

    def test_the_marketplace_versions_are_those_of_the_plugins_listed_in_folders_inside_it(self):
        top = pathlib.Path(self.enterContext(tempfile.TemporaryDirectory()))
        (top / '.claude-plugin').mkdir()
        (top / '.claude-plugin' / 'marketplace.json').write_text(json.dumps({'plugins': [
            {'name': 'linter', 'source': './linter'}, {'name': 'notes', 'source': './notes'},
            {'name': 'outside', 'source': '../outside'}, {'name': 'remote', 'source': {'source': 'github', 'repo': 'a/b'}},
            {'name': 'unversioned', 'source': './unversioned'}]}))
        for name, manifest in [('linter', {'version': '1.3.0'}), ('notes', {'version': '2.0.0'}), ('unversioned', {})]:
            (top / name / '.claude-plugin').mkdir(parents=True)
            (top / name / '.claude-plugin' / 'plugin.json').write_text(json.dumps(manifest))
        self.assertEqual(ts.marketplace_versions(top), {'linter': '1.3.0', 'notes': '2.0.0'})
        self.assertEqual(ts.marketplace_versions(top / 'linter'), {}, 'a folder with no marketplace.json lists none')

    def test_a_session_without_a_version_names_none(self):
        self.fill()
        self.process(A)
        web, base = self.serve()
        by = {r['session']: r for r in self.get(f'{base}/api/sessions')[1]}
        self.assertEqual((by[A]['version'], by[A]['behind']), (None, False))

    def book_file(self, session, b, written):
        path = self.claude / 'threads-dir' / 'books' / f'{session}.json'
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({'session': session, 'written': written, 'book': b}))
        self.transcribed(session)

    def test_a_sessions_book_file_lists_it_with_the_record_its_store_keeps_and_beats_an_older_store_book(self):
        self.store('threads_one-111.json', {B: book(thread('stale'))}, **{f'drafts:{A}': {'q1': {'note': 'hm'}}, f'version:{A}': '1.2.0'})
        self.book_file(A, book(thread('parser')), 5000)
        self.book_file(B, book(thread('fresh')), 5000)
        web, base = self.serve()
        rows = {r['session']: r for r in self.get(f'{base}/api/sessions')[1]}
        self.assertEqual((rows[A]['updated'], rows[A]['version']), (5000, '1.2.0'))
        _, s = self.get(f'{base}/api/s/{A}')
        self.assertEqual(([t['id'] for t in s['book']['threads']], s['drafts']), (['parser'], {'q1': {'note': 'hm'}}))
        _, s = self.get(f'{base}/api/s/{B}')
        self.assertEqual([t['id'] for t in s['book']['threads']], ['fresh'])

    def test_it_serves_one_sessions_book_and_the_pages(self):
        self.fill()
        web, base = self.serve()
        status, s = self.get(f'{base}/api/s/{A}')
        self.assertEqual((status, s['name'], [t['id'] for t in s['book']['threads']]), (200, 'parser work', ['parser']))
        self.assertEqual(self.get(f'{base}/api/s/{B}'), (404, None))
        self.assertEqual(self.get(f'{base}/api/s/..%2Fx')[0], 404)
        self.assertIn('<title>threads</title>', self.get(base)[1])
        self.assertIn('<title>threads</title>', self.get(f'{base}/s/{A}')[1])
        self.assertEqual(self.get(f'{base}/nope')[0], 404)

    def test_it_serves_the_verbs_of_a_session_and_the_transcript_in_pages(self):
        self.store('threads_one-111.json', {A: book(thread('p', events=[event('status', 5, detail='Testing it')]))})
        self.transcript(A, user('one'), assistant('u1', {'type': 'text', 'text': 'two'}), user('three'))
        web, base = self.serve()
        self.assertEqual(self.get(f'{base}/api/s/{A}')[1]['verbs'], ['testing'])
        status, whole = self.get(f'{base}/api/s/{A}/transcript')
        self.assertEqual((status, [r['n'] for r in whole['rows']], whole['more']), (200, [1, 2, 3], False))
        _, page = self.get(f'{base}/api/s/{A}/transcript?after=1&limit=1')
        self.assertEqual(([r['n'] for r in page['rows']], page['more'], page['rows'][0]['uuid']), ([2], True, 'u1'))
        self.assertEqual(self.get(f'{base}/api/s/{A}/transcript?after=3')[1], {'rows': [], 'more': False})
        self.assertEqual(self.get(f'{base}/api/s/{A}/transcript?after=x')[0], 400)
        self.assertEqual(self.get(f'{base}/api/s/{A}/transcript?limit=0')[0], 400)
        self.assertEqual(self.get(f'{base}/api/s/{B}/transcript')[0], 404, 'no threads')
        self.store('threads_two-222.json', {C: book(thread('d'))})
        self.assertEqual(self.get(f'{base}/api/s/{C}/transcript')[0], 404, 'no transcript')
        self.assertEqual(self.get(f'{base}/api/s/{A}/transcript', host='evil.example')[0], 403)

    def test_it_serves_a_sessions_compactions_and_each_ones_whole_text(self):
        self.store('threads_one-111.json', {A: book(thread('p'))})
        text = '# Handoff\n\n' + 'Next.\n' * 4000
        self.transcript(A, user('one'),
                        {'type': 'system', 'subtype': 'compact_boundary', 'timestamp': '2030-01-01T01:00:00Z', 'compactMetadata': {'trigger': 'manual'}},
                        user(text), user('two'))
        web, base = self.serve()
        _, s = self.get(f'{base}/api/s/{A}')
        self.assertEqual(s['compactions'], [{'n': 2, 'kind': 'compaction', 'trigger': 'manual', 'summary': '# Handoff', 'at': '2030-01-01T01:00:00Z'}])
        status, found = self.get(f'{base}/api/s/{A}/compaction/2')
        self.assertEqual((status, found), (200, {'n': 2, 'at': '2030-01-01T01:00:00Z', 'trigger': 'manual', 'text': text}))
        self.assertEqual(self.get(f'{base}/api/s/{A}/compaction/1')[0], 404, 'a prompt row')
        self.assertEqual(self.get(f'{base}/api/s/{A}/compaction/9')[0], 404, 'no such row')
        self.assertEqual(self.get(f'{base}/api/s/{A}/compaction/x')[0], 404)
        self.assertEqual(self.get(f'{base}/api/s/{B}/compaction/2')[0], 404, 'no threads')
        self.assertEqual(web.compactions(C), [], 'no transcript')

    def test_it_serves_a_background_task_with_its_output_and_a_subagents_transcript(self):
        out = self.claude / 'tmp-tasks'
        out.mkdir()
        (out / 'b7.output').write_text('building\r50%\r100%\ndone\n')
        (out / 'x.output').write_text('not its file\n')
        tasks = [{'id': 'b7', 'description': 'Build', 'kind': 'command', 'output': str(out / 'b7.output')},
                 {'id': 'b8', 'description': 'Lint', 'kind': 'command', 'output': str(out / 'x.output')},
                 {'id': 'b9', 'description': 'Gone', 'kind': 'command', 'output': str(out / 'b9.output')},
                 {'id': 'a4', 'description': 'Review', 'kind': 'subagent', 'ended': 'completed'},
                 {'id': 'a5', 'description': 'Recorded without its kind'}]
        self.store('threads_one-111.json', {A: {**book(thread('p')), 'tasks': tasks}})
        sub = self.claude / 'projects' / '-scratch-app' / A / 'subagents'
        sub.mkdir(parents=True)
        (sub / 'agent-a5.jsonl').write_text(json.dumps({**user('Look.'), 'isSidechain': True}) + '\n')
        (sub / 'agent-a4.jsonl').write_text(''.join(json.dumps({**r, 'isSidechain': True}) + '\n' for r in (
            user('Review the parser.'), assistant('u9', {'type': 'text', 'text': 'It looks fine.'}))))
        web, base = self.serve()
        status, found = self.get(f'{base}/api/s/{A}/task/b7')
        self.assertEqual(status, 200)
        self.assertEqual(found['task']['description'], 'Build')
        self.assertEqual(found['output'], {'kind': 'text', 'size': 23, 'head': '100%\ndone\n', 'tail': '', 'omittedBytes': 0, 'omittedLines': 0})
        self.assertEqual(self.get(f'{base}/api/s/{A}/task/b8')[1]['output']['kind'], 'none', 'a file not named for it')
        self.assertEqual(self.get(f'{base}/api/s/{A}/task/b9')[1]['output'], {'kind': 'none', 'reason': 'Its output file is gone.'})
        _, agent = self.get(f'{base}/api/s/{A}/task/a4')
        self.assertEqual([(r['kind'], r['text']) for r in agent['output']['rows']], [('prompt', 'Review the parser.'), ('text', 'It looks fine.')])
        self.assertEqual(self.get(f'{base}/api/s/{A}/task/a5')[1]['output']['rows'][0]['text'], 'Look.', 'a subagent recorded without its kind')
        self.assertEqual(self.get(f'{base}/api/s/{A}/task/nope')[0], 404)
        self.assertEqual(self.get(f'{base}/api/s/{A}/task/..%2Fx')[0], 404)

    def test_a_subagents_root_cause_analyses_are_found_in_its_transcript(self):
        def rows(*rs):
            return ''.join(json.dumps({**r, 'isSidechain': True}) + '\n' for r in rs)
        start = assistant('u1', {'type': 'tool_use', 'id': 't1', 'name': 'Bash', 'input': {'command': 'rootcause start <<EOF\n{}\nEOF'}})
        started = {'type': 'user', 'message': {'role': 'user', 'content': [
            {'type': 'tool_result', 'tool_use_id': 't1', 'content': [{'type': 'text', 'text': 'Started rc-20300101-a1b2c3. What is it for?'}]}]}}
        # Another command whose output names an analysis, as a search of old analyses would, does not count.
        grep = assistant('u2', {'type': 'tool_use', 'id': 't2', 'name': 'Bash', 'input': {'command': 'grep -r Started ~/.claude'}})
        found = {'type': 'user', 'message': {'role': 'user', 'content': [
            {'type': 'tool_result', 'tool_use_id': 't2', 'content': 'x.log: Started rc-20290101-ffffff.'}]}}
        tasks = [{'id': 'a6', 'description': 'Find why the export drops a row', 'kind': 'subagent'},
                 {'id': 'a7', 'description': 'Find why the build is slow', 'kind': 'subagent', 'ended': 'completed'},
                 {'id': 'a8', 'description': 'Review the parser', 'kind': 'subagent'}]
        self.store('threads_one-111.json', {A: {**book(thread('p')), 'tasks': tasks}})
        self.transcript(A, user('one'))
        sub = self.claude / 'projects' / '-scratch-app' / A / 'subagents'
        sub.mkdir(parents=True)
        (sub / 'agent-a6.jsonl').write_text(rows(user('Find it.'), grep, found))
        (sub / 'agent-a7.jsonl').write_text(rows(user('Find it.'), start, started))
        (sub / 'agent-a8.jsonl').write_text(rows(user('Review it.')))
        web, base = self.serve()
        self.assertEqual(self.get(f'{base}/api/s/{A}')[1]['analyses'], {})
        with open(sub / 'agent-a6.jsonl', 'a') as f:
            f.write(rows(start, started))
        self.assertEqual(self.get(f'{base}/api/s/{A}')[1]['analyses'], {'a6': ['rc-20300101-a1b2c3']},
                         'a running subagent, from what it appended; not one that ended')
        self.assertEqual(self.get(f'{base}/api/s/{A}/task/a7')[1]['analyses'], ['rc-20300101-a1b2c3'], 'an ended one on its page')
        self.assertEqual(self.get(f'{base}/api/s/{A}/task/a8')[1]['analyses'], [])

    def test_a_long_output_keeps_its_first_and_last_lines_and_counts_what_it_leaves_out(self):
        path = self.claude / 'long.output'
        path.write_text(''.join(f'line {i}\n' for i in range(1000)))
        parts = ts.output_parts(path)
        head, tail = parts['head'].splitlines(), parts['tail'].splitlines()
        self.assertEqual((len(head), head[0], head[-1]), (ts.OUTPUT_HEAD, 'line 0', f'line {ts.OUTPUT_HEAD - 1}'))
        self.assertEqual((len(tail), tail[0], tail[-1]), (ts.OUTPUT_TAIL, f'line {1000 - ts.OUTPUT_TAIL}', 'line 999'))
        self.assertEqual(parts['omittedLines'], 1000 - ts.OUTPUT_HEAD - ts.OUTPUT_TAIL)
        self.assertEqual(parts['omittedBytes'] + len(parts['head']) + len(parts['tail']), parts['size'])
        # One line longer than a part is cut by bytes.
        path.write_text('x' * (3 * ts.OUTPUT_PART_MAX))
        parts = ts.output_parts(path)
        self.assertEqual((len(parts['head']), len(parts['tail'])), (ts.OUTPUT_PART_MAX, ts.OUTPUT_PART_MAX))
        self.assertEqual(parts['omittedBytes'], ts.OUTPUT_PART_MAX)

    def test_the_transcript_route_reads_only_what_was_appended(self):
        self.store('threads_one-111.json', {A: book(thread('p'))})
        self.transcript(A, user('one'), user('two'))
        web, base = self.serve()
        self.assertEqual([r['text'] for r in self.get(f'{base}/api/s/{A}/transcript')[1]['rows']], ['one', 'two'])
        path = self.claude / 'projects' / '-scratch-app' / f'{A}.jsonl'
        with open(path, 'a') as f:
            f.write(json.dumps(user('three')) + '\n')
        with unittest.mock.patch.object(ts.TranscriptRows, 'parse', autospec=True, side_effect=ts.TranscriptRows.parse) as parse:
            _, page = self.get(f'{base}/api/s/{A}/transcript?after=2')
        self.assertEqual(([r['n'] for r in page['rows']], page['rows'][0]['text']), ([3], 'three'))
        self.assertEqual(parse.call_count, 1, 'only the appended line is parsed')

    def test_a_large_answer_goes_gzipped_to_a_client_that_takes_it(self):
        self.store('threads_one-111.json', {A: book(thread('p', events=[event('status', i, detail='x' * 100) for i in range(1, 1500)]))})
        web, base = self.serve()
        request = urllib.request.Request(f'{base}/api/s/{A}', headers={'Accept-Encoding': 'gzip'})
        with urllib.request.urlopen(request, timeout=5) as r:
            body, encoding = r.read(), r.headers['Content-Encoding']
        self.assertEqual(encoding, 'gzip')
        self.assertEqual(json.loads(ts.gzip.decompress(body))['session'], A)
        self.assertLess(len(body), ts.GZIP_OVER)
        with urllib.request.urlopen(f'{base}/api/s/{A}', timeout=5) as r:
            self.assertIsNone(r.headers['Content-Encoding'], 'not asked for, not sent')
            self.assertEqual(json.loads(r.read())['session'], A)
        request = urllib.request.Request(f'{base}/api/version', headers={'Accept-Encoding': 'gzip'})
        with urllib.request.urlopen(request, timeout=5) as r:
            self.assertIsNone(r.headers['Content-Encoding'], 'a small answer goes as it is')

    def test_the_page_loads_its_libraries_by_a_tag_naming_their_contents(self):
        web, base = self.serve()
        page = self.get(f'{base}/')[1]
        tag = web.vendor_tag
        self.assertNotIn('__VENDOR_TAG__', page)
        self.assertIn(f'/vendor/{tag}', page)
        self.assertIn('katex/katex.min.css', web.vendor)
        with urllib.request.urlopen(f'{base}/vendor/{tag}/katex/katex.min.css', timeout=5) as r:
            self.assertEqual((r.headers['Content-Type'], r.headers['Cache-Control']), ('text/css; charset=utf-8', 'public, max-age=31536000, immutable'))
            self.assertEqual(r.read(), web.vendor['katex/katex.min.css'])
        # A page from before a restart asks by an old tag: it gets the files, but may not keep them.
        with urllib.request.urlopen(f'{base}/vendor/0123456789ab/katex/katex.min.css', timeout=5) as r:
            self.assertEqual(r.headers['Cache-Control'], 'no-store')
        # Script goes compressed to a browser that takes it.
        request = urllib.request.Request(f'{base}/vendor/{tag}/mermaid/mermaid.min.js', headers={'Accept-Encoding': 'gzip'})
        with urllib.request.urlopen(request, timeout=5) as r:
            self.assertEqual(r.headers['Content-Encoding'], 'gzip')
            self.assertEqual(ts.gzip.decompress(r.read()), web.vendor['mermaid/mermaid.min.js'])
        # Only the vendor files: nothing else of the plugin's folder, and nothing above it.
        for bad in ('/vendor/x/katex/LICENSE', f'/vendor/{tag}/../bin/threads-server', f'/vendor/{tag}/index.html', f'/vendor/{tag}/katex/nope.js'):
            self.assertEqual(self.get(base + bad)[0], 404, bad)

    def test_a_server_without_its_libraries_still_serves_the_page(self):
        with unittest.mock.patch.object(ts, 'VENDOR', self.claude / 'none'):
            web, base = self.serve()
        self.assertEqual(web.vendor_tag, ts.read_vendor(self.claude / 'none')[1])
        self.assertEqual(self.get(f'{base}/')[0], 200)
        self.assertEqual(self.get(f'{base}/vendor/{web.vendor_tag}/katex/katex.min.js')[0], 404)

    def test_posts_and_slow_requests_go_to_the_request_log_which_stays_small(self):
        self.fill()
        web, base = self.serve()
        self.post(f'{base}/s/{A}/messages', {'text': 'hello'}, {'X-Forwarded-For': '100.64.0.7'})
        self.get(f'{base}/api/sessions')
        log = self.claude / 'threads-dir' / 'requests.log'
        for _ in range(50):
            if log.exists():
                break
            time.sleep(0.02)
        lines = [json.loads(l) for l in log.read_text().splitlines()]
        self.assertEqual([(l['method'], l['path'], l['code'], l['peer'], l['forwarded']) for l in lines],
                         [('POST', f'/s/{A}/messages', 200, '127.0.0.1', '100.64.0.7')], 'a quick GET is not kept')
        self.assertIsInstance(lines[0]['ms'], int)
        with unittest.mock.patch.object(ts, 'SLOW_SECONDS', 0):
            self.get(f'{base}/api/sessions')
            time.sleep(0.1)
        self.assertIn('/api/sessions', log.read_text())
        requests = ts.RequestLog(log)
        with unittest.mock.patch.object(ts, 'LOG_MAX', 400):
            for i in range(10):
                requests.add('POST', f'/s/{A}/read', 200, 0.01, '127.0.0.1')
        self.assertLessEqual(log.stat().st_size, 400)
        self.assertTrue(log.with_name('requests.log.1').exists())

    def test_events_name_what_changed_of_a_session(self):
        self.fill()
        web, base = self.serve()
        with urllib.request.urlopen(f'{base}/events', timeout=5) as r:
            r.readline()
            r.readline()
            self.post(f'{base}/s/{A}/messages', {'text': 'hello'})
            self.assertEqual(self.change(r), {A: ['outbox']})
            self.store('threads_one-111.json', {A: book(thread('parser'), questions=[question('q1', 'parser')]), B: book()},
                       **{f'drafts:{A}': {'q1': {'picks': ['x'], 'note': ''}}})
            self.assertEqual(self.change(r), {A: ['drafts']})

    def change(self, r):
        """The next change event of an event stream, as {session: kinds}, after checking the unnamed event that
        lists the same sessions for a page of an earlier shape."""
        self.assertEqual(r.readline(), b'event: change\n')
        changed = json.loads(r.readline().decode().removeprefix('data: '))
        self.assertEqual(r.readline(), b'\n')
        self.assertEqual(r.readline(), f'data: {json.dumps(sorted(changed))}\n'.encode())
        self.assertEqual(r.readline(), b'\n')
        return changed

    def test_events_name_a_session_whose_transcript_grew(self):
        self.store('threads_one-111.json', {A: book(thread('p'))})
        self.transcript(A, user('one'))
        web, base = self.serve()
        with urllib.request.urlopen(f'{base}/events', timeout=5) as r:
            r.readline()
            r.readline()
            self.transcript(A, user('one'), user('two'))
            self.assertEqual(self.change(r), {A: ['transcript']}, 'only the transcript: the page fetches its new rows alone')

    def test_it_refuses_a_foreign_host(self):
        self.fill()
        web, base = self.serve()
        self.assertEqual(self.get(f'{base}/api/sessions', host='evil.example')[0], 403)
        self.assertEqual(self.get(f'{base}/api/sessions', host='localhost:1234')[0], 200)

    def test_it_never_writes_the_store(self):
        self.fill()
        files = sorted((self.claude / 'plugins' / 'store').glob('*'))
        before = [(f.read_bytes(), f.stat().st_mtime_ns) for f in files]
        web, base = self.serve()
        self.get(f'{base}/api/sessions')
        self.get(f'{base}/api/s/{A}')
        self.assertEqual([(f.read_bytes(), f.stat().st_mtime_ns) for f in files], before)
        self.assertEqual(sorted((self.claude / 'plugins' / 'store').glob('*')), files)

    def test_a_file_caught_mid_write_keeps_what_was_read(self):
        self.fill()
        web, base = self.serve()
        self.assertEqual(len(self.get(f'{base}/api/sessions')[1]), 2)
        path = self.claude / 'plugins' / 'store' / 'threads_two-222.json'
        path.write_text('{"sessions": {')
        os.utime(path, ns=(1, 2))
        self.assertEqual(len(self.get(f'{base}/api/sessions')[1]), 2)

    def test_events_name_the_sessions_whose_book_or_liveness_changed(self):
        self.fill()
        web, base = self.serve()
        with urllib.request.urlopen(f'{base}/events', timeout=5) as r:
            self.assertEqual(r.readline(), b': hello\n')
            r.readline()
            self.assertEqual(web.clients, 1)
            self.assertTrue(web.is_wanted())
            self.store('threads_two-222.json', {C: book(thread('docs', events=[event('asked', 5, question='q1')]), thread('extra'))})
            self.assertEqual(self.change(r), {C: ['book']})
            (self.claude / 'sessions' / f'{os.getpid()}.json').unlink()
            self.assertEqual(self.change(r), {A: ['row']})

    def post(self, url, body=None, headers=None, raw=None):
        data = raw if raw is not None else json.dumps(body).encode()
        request = urllib.request.Request(url, data=data, method='POST', headers={'Content-Type': 'application/json', **(headers or {})})
        try:
            with urllib.request.urlopen(request, timeout=5) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            e.close()
            return e.code, None

    def test_a_posted_message_is_queued_in_the_servers_own_folder_with_an_id_that_counts_up(self):
        web, base = self.serve()
        status, first = self.post(f'{base}/s/{A}/messages', {'text': 'q1: yes'})
        _, second = self.post(f'{base}/s/{A}/messages', {'text': 'q2: no'})
        _, other = self.post(f'{base}/s/{B}/messages', {'text': 'hello'})
        self.assertEqual((status, first['id'], second['id'], other['id']), (200, 1, 2, 1))
        self.assertEqual([m['text'] for m in web.outbox.pending(A)], ['q1: yes', 'q2: no'])
        self.assertEqual(sorted(p.name for p in (self.claude / 'threads-dir' / 'outbox').glob('*.json')), sorted([f'{A}.json', f'{B}.json']))
        self.assertEqual(list((self.claude / 'plugins' / 'store').glob('*')), [])

    def test_a_message_keeps_the_cards_the_page_built_it_from(self):
        web, base = self.serve()
        url = f'{base}/s/{A}/messages'
        cards = [{'id': 'q1', 'picks': ['Resize, then crop'], 'notes': {'Resize, then crop': 'square'}}, {'id': 'q2', 'picks': [], 'note': 'later'}]
        self.assertEqual(self.post(url, {'text': '[[db]]\nq1: Resize, then crop\nq2: later', 'answered': cards})[0], 200)
        self.assertEqual(self.post(url, {'text': 'hello', 'answered': []})[0], 200)
        for answered in ({'id': 'q1'}, [{'id': 'x1', 'picks': []}], [{'id': 'q1', 'picks': [1]}], [{'id': 'q1', 'picks': [], 'extra': 1}],
                         [{'id': 'q1', 'picks': [], 'notes': {'a': 1}}], ['q1']):
            self.assertEqual(self.post(url, {'text': 'x', 'answered': answered})[0], 400, answered)
        self.assertEqual([m.get('answered') for m in web.outbox.pending(A)], [cards, None])

    def test_a_message_that_starts_a_thread_is_queued_marked_so(self):
        web, base = self.serve()
        url = f'{base}/s/{A}/messages'
        self.assertEqual(self.post(url, {'text': 'Sort the photos by date', 'newThread': True})[0], 200)
        self.assertEqual(self.post(url, {'text': 'and by place', 'newThread': False})[0], 200)
        self.assertEqual(self.post(url, {'text': 'x', 'newThread': 'yes'})[0], 400)
        self.assertEqual([m.get('newThread') for m in web.outbox.pending(A)], [True, None])
        # follow prints it with its mark.
        self.assertEqual([ts.followed(m).get('newThread') for m in web.outbox.pending(A)], [True, None])

    def test_a_post_is_refused_from_another_site_host_type_or_body(self):
        web, base = self.serve()
        url = f'{base}/s/{A}/messages'
        self.assertEqual(self.post(url, {'text': 'x'}, {'Origin': 'http://evil.example'})[0], 403)
        self.assertEqual(self.post(url, {'text': 'x'}, {'Host': 'evil.example'})[0], 403)
        self.assertEqual(self.post(url, {'text': 'x'}, {'Origin': base})[0], 200)
        self.assertEqual(self.post(url, {'text': 'x'}, {'Content-Type': 'text/plain'})[0], 415)
        for body in ({'text': ''}, {'text': '  '}, {'text': 5}, {}, ['x'], {'text': 'x' * 100_001}):
            self.assertEqual(self.post(url, body)[0], 400, body)
        self.assertEqual(self.post(url, raw=b'{nope')[0], 400)
        self.assertEqual(self.post(f'{base}/s/../messages', {'text': 'x'})[0], 404)
        self.assertEqual(self.post(f'{base}/s/{A}/other', {'text': 'x'})[0], 404)
        self.assertEqual([m['text'] for m in web.outbox.pending(A)], ['x'])

    def test_read_marks_and_drafts_are_queued_as_entries_of_their_kind(self):
        web, base = self.serve()
        self.assertEqual(self.post(f'{base}/s/{A}/read', {'ids': [4, 7]})[0], 200)
        draft = {'picks': ['SQLite'], 'note': 'one worker', 'notes': {'JSON': 'too slow'}, 'revision': 2}
        self.assertEqual(self.post(f'{base}/s/{A}/drafts', {'question': 'q3', 'draft': draft})[0], 200)
        self.assertEqual(self.post(f'{base}/s/{A}/drafts', {'question': 'q4', 'draft': None})[0], 200)
        kept = [{k: v for k, v in m.items() if k != 'at'} for m in web.outbox.pending(A)]
        self.assertEqual(kept, [{'id': 1, 'kind': 'read', 'ids': [4, 7]}, {'id': 2, 'kind': 'draft', 'question': 'q3', 'draft': draft},
                                {'id': 3, 'kind': 'draft', 'question': 'q4', 'draft': None}])

    def test_a_read_mark_or_draft_that_is_not_well_formed_is_refused(self):
        web, base = self.serve()
        for body in ({}, {'ids': []}, {'ids': ['1']}, {'ids': [True]}, {'ids': list(range(10_001))}):
            self.assertEqual(self.post(f'{base}/s/{A}/read', body)[0], 400, body)
        for body in ({'draft': None}, {'question': 'x3', 'draft': None}, {'question': 'q3'}, {'question': 'q3', 'draft': {'picks': []}},
                     {'question': 'q3', 'draft': {'picks': [1], 'note': ''}}, {'question': 'q3', 'draft': {'picks': [], 'note': '', 'none': False}},
                     {'question': 'q3', 'draft': {'picks': [], 'note': '', 'revision': -1}}, {'question': 'q3', 'draft': {'picks': [], 'note': '', 'extra': 1}},
                     {'question': 'q3', 'draft': {'picks': [], 'note': '', 'notes': {'x': 1}}}, {'question': 'q3', 'draft': {'picks': [], 'note': '', 'notes': ['x']}}):
            self.assertEqual(self.post(f'{base}/s/{A}/drafts', body)[0], 400, body)
        self.assertEqual(web.outbox.pending(A), [])

    def test_a_session_serves_its_drafts_and_the_messages_still_queued_for_it(self):
        self.fill()
        self.store('threads_one-111.json', {A: book(thread('parser'), questions=[question('q1', 'parser')])},
                   **{f'drafts:{A}': {'q1': {'picks': ['Yes'], 'note': ''}}})
        web, base = self.serve()
        self.post(f'{base}/s/{A}/messages', {'text': 'q1: Yes'})
        self.post(f'{base}/s/{A}/read', {'ids': [1]})
        _, s = self.get(f'{base}/api/s/{A}')
        self.assertEqual(s['drafts'], {'q1': {'picks': ['Yes'], 'note': ''}})
        self.assertEqual([(m['id'], m['text']) for m in s['outbox']], [(1, 'q1: Yes')], 'only messages, not read marks')
        _, c = self.get(f'{base}/api/s/{C}')
        self.assertEqual((c['drafts'], c['outbox']), ({}, []))

    def test_a_held_message_is_served_with_the_reason_claude_code_refused_it(self):
        self.fill()
        reason = 'the session was stopped and nobody has sent input since'
        held = {f'held:{A}': {'reason': reason, 'at': 5}, f'held:{C}': {'reason': reason, 'at': 5}}
        self.store('threads_one-111.json', {A: book(thread('parser'), questions=[question('q1', 'parser')]), B: book()}, **held)
        web, base = self.serve()
        # With nothing queued, nothing is held.
        self.assertIsNone(self.get(f'{base}/api/s/{A}')[1]['held'])
        queued = web.outbox.add(A, '[[parser]] Which lexer?')
        self.assertEqual(self.get(f'{base}/api/s/{A}')[1]['held'], {'reason': reason, 'at': 5})
        # A session that is not running holds nothing.
        web.outbox.add(C, '[[docs]] And the guide?')
        self.assertIsNone(self.get(f'{base}/api/s/{C}')[1]['held'])
        # Discard drops the message, and nothing is held once no message is queued.
        self.assertEqual(self.post(f'{base}/s/{A}/outbox/{queued["id"]}/discard', {}), (200, {'discarded': True, 'taken': False}))
        self.assertIsNone(self.get(f'{base}/api/s/{A}')[1]['held'])

    def test_the_page_discards_a_message_only_until_the_hooks_claim_it(self):
        self.fill()
        web, base = self.serve()
        first = web.outbox.add(A, '[[parser]] Which lexer?')
        second = web.outbox.add(A, '[[parser]] q1: Hand-written')
        url = lambda m: f'{base}/s/{A}/outbox/{m["id"]}/discard'
        # Claimed, a message stays, marked taken for the page, and the page cannot discard it.
        self.assertTrue(web.outbox.claim(A, first['id']))
        self.assertEqual(self.post(url(first), {}), (200, {'discarded': False, 'taken': True}))
        self.assertEqual([(m['id'], m.get('taken')) for m in self.get(f'{base}/api/s/{A}')[1]['outbox']], [(1, True), (2, None)])
        # Given back, as when Claude Code refuses it, it can be discarded again, and keeps its place.
        self.assertTrue(web.outbox.claim(A, first['id'], False))
        self.assertEqual([m['id'] for m in web.outbox.pending(A)], [1, 2])
        self.assertEqual(self.post(url(first), {}), (200, {'discarded': True, 'taken': False}))
        # A discarded message leaves an entry for the hooks, with its text, and leaves the page's queue for its
        # list of discarded messages, which a later message does not clear.
        self.assertEqual([(m.get('kind'), m['text']) for m in web.outbox.pending(A)], [(None, '[[parser]] q1: Hand-written'), ('discarded', '[[parser]] Which lexer?')])
        web.outbox.add(A, '[[parser]] And the docs?')
        served = self.get(f'{base}/api/s/{A}')[1]
        self.assertEqual([m['id'] for m in served['outbox']], [2, 4])
        self.assertEqual([(m['id'], m['text'], m['at']) for m in served['discarded']], [(1, '[[parser]] Which lexer?', first['at'])])
        self.assertIsInstance(served['discarded'][0]['discarded'], int)
        # Gone, a message can be neither discarded nor claimed.
        self.assertEqual(self.post(url(first), {}), (200, {'discarded': False, 'taken': False}))
        self.assertFalse(web.outbox.claim(A, first['id']))
        # The hooks claim a message the page has not discarded.
        self.assertTrue(web.outbox.claim(A, second['id']))

    def ran(self, web, run, seconds=10):
        """The run once its runner recorded its end, and the message it queued."""
        until = time.monotonic() + seconds
        while time.monotonic() < until:
            found = web.runs.get(A, run['id'])
            if found.get('message'):
                return found, next(m for m in web.outbox.pending(A) if m['id'] == found['message'])
            time.sleep(0.05)
        self.fail(f'the command did not end: {web.runs.get(A, run["id"])}')

    def commands_on(self):
        """Session A runs, in a scratch folder, and its hooks let the page run commands."""
        self.fill()
        cwd = self.enterContext(tempfile.TemporaryDirectory())
        self.transcript(A, {'type': 'ai-title', 'aiTitle': 'Fix the parser'}, {'type': 'user', 'cwd': cwd})
        self.store('threads_one-111.json', {A: book(thread('parser'), questions=[question('q1', 'parser')]), B: book()}, **{f'commands:{A}': True})
        return cwd

    def upload(self, base, session, name, data, headers=None):
        return self.post(f'{base}/s/{session}/uploads?name={urllib.parse.quote(name)}', raw=data,
                         headers={'Content-Type': 'application/octet-stream', **(headers or {})})

    def test_an_uploaded_file_is_saved_in_the_shared_folder_under_a_name_of_its_own(self):
        self.fill()
        web, base = self.serve()
        uploads = web.folder / 'shared' / A / 'uploads'
        self.assertEqual(self.upload(base, A, 'My Screenshot (1).png', b'\x89PNG one'),
                         (200, {'path': 'uploads/My-Screenshot-1.png', 'size': 8}))
        self.assertEqual(self.upload(base, A, 'My Screenshot (1).png', b'two'),
                         (200, {'path': 'uploads/My-Screenshot-1-2.png', 'size': 3}), 'a taken name is not replaced')
        self.assertEqual((uploads / 'My-Screenshot-1.png').read_bytes(), b'\x89PNG one')
        self.assertEqual((uploads / 'My-Screenshot-1-2.png').read_bytes(), b'two')
        for raw, saved in (('../../etc/passwd', 'passwd'), ('C:\\x\\notes.txt', 'notes.txt'), ('.bashrc', 'bashrc'),
                           ('', 'file'), ('é.md', 'md'), ('a' * 300 + '.tar.gz', 'a' * 97 + '.gz'), ('', 'file-2')):
            self.assertEqual(self.upload(base, A, raw, b'x')[1]['path'], f'uploads/{saved}', raw)
        self.assertEqual(self.upload(base, A, 'empty.txt', b''), (200, {'path': 'uploads/empty.txt', 'size': 0}))
        self.assertEqual(sorted(p.name for p in uploads.iterdir() if p.name.startswith('.')), [], 'no temporary file is left')

    def test_an_upload_is_refused_when_too_large_of_another_kind_or_site_or_for_no_session(self):
        self.fill()
        web, base = self.serve()
        with unittest.mock.patch.object(ts, 'UPLOAD_MAX', 4):
            self.assertEqual(self.upload(base, A, 'big.bin', b'12345')[0], 413)
            self.assertEqual(self.upload(base, A, 'fits.bin', b'1234')[0], 200)
        self.assertEqual(self.post(f'{base}/s/{A}/uploads?name=x', {'a': 1})[0], 415)
        self.assertEqual(self.upload(base, A, 'x', b'x', headers={'Origin': 'http://example.com'})[0], 403)
        self.assertEqual(self.upload(base, 'a1b2c3d4-e5f6-4000-8000-0000000000ff', 'x', b'x')[0], 404)
        self.assertEqual([p.name for p in (web.folder / 'shared' / A / 'uploads').iterdir()], ['fits.bin'])

    def test_the_page_runs_commands_only_where_the_hooks_allow_it(self):
        self.fill()
        web, base = self.serve()
        # Hooks that never allowed commands: no command mode, and the route refuses.
        self.assertFalse(self.get(f'{base}/api/s/{A}')[1]['commands'])
        self.assertEqual(self.post(f'{base}/s/{A}/runs', {'command': 'true'})[0], 403)
        self.commands_on()
        self.assertTrue(self.get(f'{base}/api/s/{A}')[1]['commands'])
        for body in ({}, {'command': '  '}, {'command': 'x' * (ts.COMMAND_MAX + 1)}, {'command': 'true', 'thread': '../x'}):
            self.assertEqual(self.post(f'{base}/s/{A}/runs', body)[0], 400, body)
        # A session that is not running is not asked, nor one from another site.
        self.assertEqual(self.post(f'{base}/s/{C}/runs', {'command': 'true'})[0], 409)
        self.assertEqual(self.post(f'{base}/s/{A}/runs', {'command': 'true'}, headers={'Origin': 'http://example.com'})[0], 403)
        self.assertEqual(web.runs.load(A)['runs'], [])

    def test_a_command_runs_in_the_session_folder_and_its_output_goes_to_claude(self):
        cwd = self.commands_on()
        web, base = self.serve()
        status, run = self.post(f'{base}/s/{A}/runs', {'command': 'pwd; echo to stderr >&2; exit 3', 'thread': 'parser'})
        self.assertEqual((status, run['command'], run['thread'], run['cwd']), (200, 'pwd; echo to stderr >&2; exit 3', 'parser', cwd))
        done, message = self.ran(web, run)
        self.assertEqual((done['code'], done.get('signal'), done['cut']), (3, None, False))
        log = web.runs.log_of(A, run['id'])
        self.assertEqual(log.read_text(), f'{os.path.realpath(cwd)}\nto stderr\n')
        self.assertTrue(message['text'].startswith(f'[[parser]] I ran a command from the web page, in {cwd}: `pwd; echo to stderr >&2; exit 3`\nIt exited with code 3 after'))
        self.assertIn(f'```\n{os.path.realpath(cwd)}\nto stderr\n```', message['text'])
        self.assertNotIn(str(log), message['text'], 'whole output needs no log')
        # The page lists it, with the end of its log.
        status, listed = self.get(f'{base}/api/s/{A}/runs')
        self.assertEqual((status, [r['id'] for r in listed], listed[0]['tail'], listed[0]['log'], listed[0]['lost']),
                         (200, [run['id']], log.read_text(), f'commands/{run["id"]}.log', False))

    def test_a_command_run_in_a_questions_discussion_goes_to_claude_tagged_with_the_question(self):
        self.commands_on()
        web, base = self.serve()
        status, run = self.post(f'{base}/s/{A}/runs', {'command': 'echo hi', 'thread': 'q1'})
        self.assertEqual((status, run['thread']), (200, 'q1'))
        _, message = self.ran(web, run)
        self.assertTrue(message['text'].startswith('[[q1]] I ran a command from the web page'))

    def test_long_output_goes_to_claude_as_its_first_and_last_part_with_the_log(self):
        self.commands_on()
        web, base = self.serve()
        _, run = self.post(f'{base}/s/{A}/runs', {'command': 'seq 1 5000'})
        done, message = self.ran(web, run)
        text, log = message['text'], web.runs.log_of(A, run['id'])
        output = ''.join(f'{n}\n' for n in range(1, 5001))
        self.assertEqual((done['code'], done['size'], log.read_text()), (0, len(output), output))
        self.assertTrue(text.startswith('I ran a command from the web page'), 'no thread, no tag')
        self.assertIn(f'```\n{output[:5000]}\n```', text)
        self.assertIn(f'```\n{output[-5000:].rstrip()}\n```', text)
        self.assertIn(f'{len(output) - 10000:,} characters left out', text)
        self.assertIn(f'The whole output is in {log}.', text)

    def test_stop_ends_a_command_and_claude_hears_it_was_stopped(self):
        self.commands_on()
        web, base = self.serve()
        _, run = self.post(f'{base}/s/{A}/runs', {'command': 'echo started; sleep 30', 'thread': 'parser'})
        until = time.monotonic() + 10
        while not (web.runs.get(A, run['id']).get('pid') and web.runs.log_of(A, run['id']).exists()
                   and web.runs.log_of(A, run['id']).read_text()):
            self.assertLess(time.monotonic(), until)
            time.sleep(0.05)
        self.assertIn(['started\n'], [[r['tail']] for r in self.get(f'{base}/api/s/{A}/runs')[1]])
        self.assertEqual(self.post(f'{base}/s/{A}/runs/{run["id"]}/stop', {}), (200, {'stopped': True}))
        done, message = self.ran(web, run)
        self.assertEqual((done['signal'], done['code']), (signal.SIGTERM, None))
        self.assertIsInstance(done['stopped'], int)
        self.assertIn('I stopped it after', message['text'])
        self.assertEqual(self.post(f'{base}/s/{A}/runs/{run["id"]}/stop', {}), (200, {'stopped': False}), 'it ended')

    def test_a_command_with_backticks_is_fenced(self):
        run = {'command': 'echo `date`', 'thread': None, 'cwd': '/scratch/app', 'at': 0, 'ended': 1000, 'code': 0}
        text = ts.ran_message(run, b'', b'', 0, pathlib.Path('/x.log'), False)
        self.assertEqual(text, 'I ran a command from the web page, in /scratch/app:\n```sh\necho `date`\n```\nIt exited with code 0 after 1 s.\nIt printed nothing.')

    def test_a_reload_is_queued_once_and_only_for_a_running_session(self):
        self.fill()
        web, base = self.serve()
        # Hooks that never said they run a page's reload get no button, and the route refuses.
        self.assertFalse(self.get(f'{base}/api/s/{A}')[1]['reloads'])
        self.assertEqual(self.post(f'{base}/s/{A}/reload', {})[0], 409)
        self.store('threads_one-111.json', {A: book(thread('parser'), questions=[question('q1', 'parser')]), B: book()}, **{f'reloads:{A}': True})
        self.assertTrue(self.get(f'{base}/api/s/{A}')[1]['reloads'])
        status, first = self.post(f'{base}/s/{A}/reload', {})
        self.assertEqual((status, first['kind'], first['command']), (200, 'command', 'reload-plugins'))
        # A second press while the first waits gives the same entry.
        self.assertEqual(self.post(f'{base}/s/{A}/reload', {})[1]['id'], first['id'])
        # Whatever the body names, the command is the reload.
        self.assertEqual(self.post(f'{base}/s/{A}/reload', {'command': 'clear'})[1]['id'], first['id'])
        self.assertEqual([m['command'] for m in web.outbox.pending(A)], ['reload-plugins'])
        _, s = self.get(f'{base}/api/s/{A}')
        self.assertEqual((s['reloading'], s['outbox']), (True, []), 'a queued reload is no message')
        # A session that is not running is not asked, nor one from another site.
        self.assertEqual(self.post(f'{base}/s/{C}/reload', {})[0], 409)
        self.assertEqual(web.outbox.pending(C), [])
        self.assertEqual(self.post(f'{base}/s/{A}/reload', {}, {'Origin': 'http://evil.example'})[0], 403)
        # Once the session takes it, a new press queues a new one.
        web.outbox.ack(A, first['id'])
        self.assertFalse(self.get(f'{base}/api/s/{A}')[1]['reloading'])
        self.assertGreater(self.post(f'{base}/s/{A}/reload', {})[1]['id'], first['id'])

    def test_a_model_or_effort_is_queued_for_a_running_session_whose_hooks_run_it(self):
        self.fill()
        web, base = self.serve()
        books = {A: book(thread('parser'), questions=[question('q1', 'parser')]), B: book()}
        self.assertFalse(self.get(f'{base}/api/s/{A}')[1]['models'])
        self.assertEqual(self.post(f'{base}/s/{A}/model', {'model': 'sonnet'})[0], 409)
        self.store('threads_one-111.json', books, **{f'models:{A}': True, f'model:{A}': {'model': 'claude-opus-9-1', 'effort': 'high'},
                                                     f'working:{A}': True})
        _, s = self.get(f'{base}/api/s/{A}')
        self.assertEqual((s['models'], s['model'], s['effort'], s['choosing']), (True, 'claude-opus-9-1', 'high', []))
        # Queued while Claude works too: Claude Code runs it once the session is idle.
        status, first = self.post(f'{base}/s/{A}/model', {'model': 'sonnet'})
        self.assertEqual((status, first['command'], first['args']), (200, 'model', 'sonnet'))
        self.assertEqual(self.post(f'{base}/s/{A}/model', {'model': 'sonnet'})[1]['id'], first['id'])
        self.assertEqual(self.post(f'{base}/s/{A}/effort', {'effort': 'max'})[1]['args'], 'max')
        self.assertEqual(self.post(f'{base}/s/{A}/model', {'model': 'claude-haiku-9-1[1m]'})[0], 200)
        self.assertEqual(self.get(f'{base}/api/s/{A}')[1]['choosing'],
                         [{'command': 'model', 'args': 'sonnet'}, {'command': 'effort', 'args': 'max'},
                          {'command': 'model', 'args': 'claude-haiku-9-1[1m]'}])
        # Only a name /model takes and a level /effort takes, and only from this site.
        for route, body in (('model', {'model': 'sonnet; rm -rf /'}), ('model', {'model': ''}), ('model', {}),
                            ('effort', {'effort': 'extreme'}), ('effort', {'model': 'high'})):
            with self.subTest(route=route, body=body):
                self.assertEqual(self.post(f'{base}/s/{A}/{route}', body)[0], 400)
        self.assertEqual(self.post(f'{base}/s/{A}/model', {'model': 'opus'}, {'Origin': 'http://evil.example'})[0], 403)
        self.assertEqual(self.post(f'{base}/s/{C}/model', {'model': 'opus'})[0], 409)
        # A session that ended names no model.
        self.store('threads_two-222.json', {C: book(thread('docs'))}, **{f'model:{C}': {'model': 'claude-opus-9-1'}})
        self.assertIsNone(self.get(f'{base}/api/s/{C}')[1]['model'])

    def test_a_slash_command_is_queued_when_the_session_offers_it_and_it_needs_no_one_at_the_terminal(self):
        self.fill()
        web, base = self.serve()
        books = {A: book(thread('parser')), B: book()}
        run = lambda command, session=A, **more: self.post(f'{base}/s/{session}/slash', {'command': command}, **more)
        self.assertEqual(run('/compact')[0], 409, 'its hooks list no command')
        listed = [{'name': 'compact', 'description': 'Summarize'}, {'name': 'garden:compost', 'description': 'Plan'},
                  {'name': 'config', 'description': 'Settings', 'terminal': 'always'},
                  {'name': 'rename', 'description': 'Rename', 'terminal': 'bare'}, {'name': 'exit', 'description': 'Exit'}]
        ran = {'id': 1, 'command': 'context', 'args': '', 'at': 5, 'state': 'done', 'text': 'Plenty left'}
        self.store('threads_one-111.json', books, **{f'slash:{A}': listed, f'ran:{A}': ran, f'working:{A}': True})
        status, first = run('/compact keep the plan\nand the tests')
        self.assertEqual((status, first['kind'], first['command'], first['args']), (200, 'slash', 'compact', 'keep the plan\nand the tests'))
        self.assertEqual(run(' /garden:compost ')[1]['args'], '')
        self.assertEqual(run('/rename Garden plans')[1]['args'], 'Garden plans')
        s = self.get(f'{base}/api/s/{A}')[1]
        self.assertEqual((s['slash'], s['ran']), (listed, ran))
        self.assertEqual([m['command'] for m in s['slashing']], ['compact', 'garden:compost', 'rename'])
        self.assertEqual(s['outbox'], [], 'a command is no message')
        for command, status in (('/config', 422), ('/config theme', 422), ('/rename', 422), ('/plant', 404), ('compact', 400), ('/', 400),
                                (None, 400), ('/exit', 409)):
            with self.subTest(command=command):
                self.assertEqual(run(command)[0], status)
        self.assertEqual(run('/compact', C)[0], 409)
        self.assertEqual(run('/compact', headers={'Origin': 'http://evil.example'})[0], 403)
        self.store('threads_one-111.json', books, **{f'slash:{A}': listed})
        self.assertEqual(run('/exit')[0], 200, 'nothing runs in it')

    def test_a_session_whose_process_went_on_under_another_names_it(self):
        self.fill()
        web, base = self.serve()
        gone = '7c1e4b2a-9d3f-4000-8000-000000000006'
        self.assertEqual(self.get(f'{base}/api/s/{gone}/next'), (200, {'next': None}))
        self.store('threads_three-333.json', {}, **{f'next:{gone}': A, f'next:{C}': '7c1e4b2a-9d3f-4000-8000-000000000007'})
        self.assertEqual(self.get(f'{base}/api/s/{gone}/next')[1], {'next': A})
        self.assertEqual(self.get(f'{base}/api/s/{C}/next')[1], {'next': None}, 'no such session is listed')

    def test_a_slash_command_and_what_it_printed_read_as_such_in_the_conversation(self):
        self.fill()
        self.transcript(A,
                        {'type': 'user', 'message': {'content': '<command-name>/rename</command-name>\n  <command-message>rename</command-message>\n  <command-args>Garden plans</command-args>'}},
                        {'type': 'user', 'message': {'content': '<local-command-stdout>Session renamed to:\nGarden plans</local-command-stdout>'}},
                        {'type': 'user', 'message': {'content': '<local-command-stdout></local-command-stdout>'}},
                        {'type': 'user', 'message': {'content': '<command-message>garden:compost</command-message>\n<command-name>/garden:compost</command-name>'}},
                        {'type': 'user', 'message': {'content': 'What does <command-name> mean?'}})
        web, base = self.serve()
        rows = self.get(f'{base}/api/s/{A}/transcript')[1]['rows']
        self.assertEqual([(r['kind'], r['text']) for r in rows],
                         [('prompt', '/rename Garden plans'), ('notice', 'Session renamed to: Garden plans'), ('prompt', '/garden:compost'),
                          ('prompt', 'What does <command-name> mean?')])

    def test_what_a_command_printed_only_in_the_transcript_comes_with_the_command(self):
        self.fill()
        row = lambda text, at, uuid, **more: {'type': 'system', 'subtype': 'local_command', 'content': text, 'timestamp': at, 'uuid': uuid, **more}
        output = lambda text, at, uuid: row(f'<local-command-stdout>{text}</local-command-stdout>', at, uuid, commandRun={'command': 'context', 'args': ''})
        kept = [row('<command-name>/context</command-name>', '2026-03-01T10:00:05.100Z', 'u1'),
                output('\x1b[1mContext usage\x1b[22m\n\x1b[38;5;244m9k of 200k', '2026-03-01T10:00:05.100Z', 'u2')]
        # A compaction writes the rows it keeps again.
        self.transcript(A, output('An older one', '2026-03-01T09:00:00.000Z', 'u0'), *kept, *kept)
        at = 1772359205050  # 2026-03-01T10:00:05.050Z
        ran = {'id': 1, 'command': 'context', 'args': '', 'at': at, 'state': 'done'}
        books = {A: book(thread('parser')), B: book()}
        self.store('threads_one-111.json', books, **{f'ran:{A}': ran})
        web, base = self.serve()
        self.assertEqual(self.get(f'{base}/api/s/{A}')[1]['ran'], {**ran, 'text': 'Context usage\n9k of 200k'})
        rows = self.get(f'{base}/api/s/{A}/transcript')[1]['rows']
        self.assertEqual([r['text'] for r in rows], ['An older one', '/context', 'Context usage 9k of 200k'])
        # Not one from before the page asked.
        self.store('threads_one-111.json', books, **{f'ran:{A}': {**ran, 'at': at + 60_000}})
        self.assertNotIn('text', self.get(f'{base}/api/s/{A}')[1]['ran'])

    def test_the_exact_models_come_from_the_newest_cached_catalog_and_recent_transcripts(self):
        self.fill()
        web, base = self.serve()
        folder = self.claude / 'cache' / 'model-catalog'
        folder.mkdir(parents=True)
        catalog = lambda at, models: {'version': 2, 'fetchedAt': at, 'catalog': {'surface': 'cc', 'config': {'id': 'cc', 'models': models}}}
        (folder / 'one-cc.json').write_text(json.dumps(catalog(1000, [
            {'id': 'claude-opus-9-1', 'name': 'Opus 9.1', 'runtime': {'effort_levels': ['low', 'high', 'turbo']}},
            {'id': 'claude-haiku-9', 'name': 'Haiku 9'}])))
        # A newer one that lists no model, and the badges beside it, count for nothing; an older one is passed over.
        (folder / 'two-cc.json').write_text(json.dumps(catalog(3000, [])))
        (folder / 'two-cc.badges.json').write_text(json.dumps({'fetchedAt': 4000}))
        (folder / 'old-cc.json').write_text(json.dumps(catalog(10, [{'id': 'claude-opus-8', 'name': 'Opus 8'}])))
        answered = lambda model: {'type': 'assistant', 'message': {'model': model, 'content': []}}
        self.transcript(A, {'type': 'user', 'cwd': '/scratch/app'}, answered('claude-opus-9-2'), answered('claude-opus-9-1'),
                        answered('<synthetic>'))
        self.transcript(B, answered('claude-sonnet-9-1[1m]'))
        stale = self.claude / 'projects' / '-scratch-app' / f'{C}.jsonl'
        stale.write_text(json.dumps(answered('claude-fable-8')) + '\n')
        os.utime(stale, (time.time() - 40 * 86400,) * 2)
        status, models = self.get(f'{base}/api/models')
        self.assertEqual(status, 200)
        self.assertEqual(models, [{'id': 'claude-opus-9-2'},
                                  {'id': 'claude-opus-9-1', 'name': 'Opus 9.1', 'efforts': ['low', 'high']},
                                  {'id': 'claude-sonnet-9-1[1m]'},
                                  {'id': 'claude-haiku-9', 'name': 'Haiku 9'}])

    def test_the_context_size_at_the_first_request_and_now_comes_from_the_transcript(self):
        self.fill()
        web, base = self.serve()
        self.assertIsNone(self.get(f'{base}/api/s/{A}')[1]['context'], 'no response yet')
        usage = lambda i, r, w, o: {'input_tokens': i, 'cache_read_input_tokens': r, 'cache_creation_input_tokens': w, 'output_tokens': o}
        reply = lambda u, **more: {'type': 'assistant', 'message': {'role': 'assistant', 'usage': u, 'content': []}, **more}
        self.transcript(A, {'type': 'user', 'cwd': '/scratch/app'},
                        reply(usage(10, 0, 30000, 500)),
                        reply(usage(5, 30500, 2000, 800)),
                        # A subagent's request and a failed request's stand-in count for nothing.
                        reply(usage(1, 90000, 0, 10), isSidechain=True),
                        reply(usage(0, 0, 0, 0)),
                        reply(usage(3, 64000, 1000, 200)))
        self.assertEqual(self.get(f'{base}/api/s/{A}')[1]['context'], {'start': 30510, 'now': 65203})

    def test_a_restart_is_queued_once_and_only_for_an_idle_session_with_no_background_work(self):
        self.fill()
        web, base = self.serve()
        books = {A: book(thread('parser'), questions=[question('q1', 'parser')]), B: book()}
        # Hooks that never said they restart get no button, and the route refuses.
        self.assertFalse(self.get(f'{base}/api/s/{A}')[1]['restarts'])
        self.assertEqual(self.post(f'{base}/s/{A}/restart', {})[0], 409)
        # Working, or with background work, ending the process would end them.
        self.store('threads_one-111.json', books, **{f'restarts:{A}': True, f'working:{A}': True})
        self.assertEqual(self.post(f'{base}/s/{A}/restart', {})[0], 409)
        work = [{'type': 'local_bash', 'description': 'Watch the build'}]
        self.store('threads_one-111.json', books, **{f'restarts:{A}': True, f'background:{A}': work})
        self.assertEqual(self.post(f'{base}/s/{A}/restart', {})[0], 409)
        self.store('threads_one-111.json', books, **{f'restarts:{A}': True})
        self.assertTrue(self.get(f'{base}/api/s/{A}')[1]['restarts'])
        status, first = self.post(f'{base}/s/{A}/restart', {})
        self.assertEqual((status, first['kind'], first['command']), (200, 'command', 'restart'))
        self.assertEqual(self.post(f'{base}/s/{A}/restart', {})[1]['id'], first['id'])
        _, s = self.get(f'{base}/api/s/{A}')
        self.assertEqual((s['restarting'], s['reloading'], s['outbox']), (True, False, []), 'a queued restart is no reload and no message')
        # A session that is not running is not asked, nor one from another site.
        self.assertEqual(self.post(f'{base}/s/{C}/restart', {})[0], 409)
        self.assertEqual(self.post(f'{base}/s/{A}/restart', {}, {'Origin': 'http://evil.example'})[0], 403)
        web.outbox.ack(A, first['id'])
        self.assertFalse(self.get(f'{base}/api/s/{A}')[1]['restarting'])
        # The page shows how the last restart went, for a day.
        self.assertIsNone(self.get(f'{base}/api/s/{A}')[1]['restart'])
        ts.note_restart(A, web.folder, state='started', tmux='parser-work')
        self.assertEqual({k: v for k, v in self.get(f'{base}/api/s/{A}')[1]['restart'].items() if k != 'at'},
                         {'state': 'started', 'tmux': 'parser-work'})
        ts.restart_path(A, web.folder).write_text(json.dumps({'at': time.time() - ts.RESTART_SHOWN_SECONDS - 1, 'state': 'started'}))
        self.assertIsNone(self.get(f'{base}/api/s/{A}')[1]['restart'])

    def test_a_running_session_names_its_claude_code_and_whether_a_newer_one_is_installed(self):
        self.fill()
        self.process(A, nameSource='user', name='parser work', version='2.1.40')
        web, base = self.serve()
        with unittest.mock.patch.object(ts, 'installed_claude', return_value='2.1.41'):
            _, s = self.get(f'{base}/api/s/{A}')
            self.assertEqual((s['claude'], s['claudeInstalled'], s['claudeBehind']), ('2.1.40', '2.1.41', True))
            _, rows = self.get(f'{base}/api/sessions')
            self.assertEqual({r['session']: r['claudeBehind'] for r in rows}[C], False, 'no process runs C')
        with unittest.mock.patch.object(ts, 'installed_claude', return_value='2.1.40'):
            self.assertFalse(self.get(f'{base}/api/s/{A}')[1]['claudeBehind'])
        with unittest.mock.patch.object(ts, 'installed_claude', return_value=None):
            self.assertFalse(self.get(f'{base}/api/s/{A}')[1]['claudeBehind'], 'an install that names no version')

    def test_an_interrupt_is_queued_once_and_only_while_claude_works_in_a_session_whose_hooks_take_it(self):
        self.fill()
        web, base = self.serve()
        books = {A: book(thread('parser'), questions=[question('q1', 'parser')]), B: book()}
        # Hooks that never said they take an interrupt get none, working or not.
        self.store('threads_one-111.json', books, **{f'working:{A}': True})
        self.assertFalse(self.get(f'{base}/api/s/{A}')[1]['interrupts'])
        self.assertEqual(self.post(f'{base}/s/{A}/interrupt', {})[0], 409)
        # Idle, there is no turn to stop.
        self.store('threads_one-111.json', books, **{f'interrupts:{A}': True})
        self.assertTrue(self.get(f'{base}/api/s/{A}')[1]['interrupts'])
        self.assertEqual(self.post(f'{base}/s/{A}/interrupt', {})[0], 409)
        self.store('threads_one-111.json', books, **{f'interrupts:{A}': True, f'working:{A}': True})
        status, first = self.post(f'{base}/s/{A}/interrupt', {})
        self.assertEqual((status, first['kind'], first['command']), (200, 'command', 'interrupt'))
        self.assertEqual(self.post(f'{base}/s/{A}/interrupt', {})[1]['id'], first['id'])
        _, s = self.get(f'{base}/api/s/{A}')
        self.assertEqual((s['interrupting'], s['reloading'], s['outbox']), (True, False, []), 'a queued interrupt is no reload and no message')
        self.assertEqual(self.post(f'{base}/s/{A}/interrupt', {}, {'Origin': 'http://evil.example'})[0], 403)
        web.outbox.ack(A, first['id'])
        self.assertFalse(self.get(f'{base}/api/s/{A}')[1]['interrupting'])

    def running(self):
        """A server that runs as `serve` runs it, closing its port when it stops."""
        web = ts.Web(0, self.claude, self.claude / 'threads-dir')
        threading.Thread(target=web.run, daemon=True).start()
        self.addCleanup(web.server_close)
        return web, f'http://127.0.0.1:{web.server_address[1]}'

    def test_a_server_quits_only_for_a_newer_version(self):
        web, base = self.running()
        web.version = '0.9.0'
        self.assertEqual(self.get(f'{base}/api/version'), (200, {'version': '0.9.0'}))
        for newer in ('0.9.0', '0.8.12', 'x', None):
            self.assertEqual(self.post(f'{base}/api/quit', {'for': newer}), (200, {'quit': False}), newer)
        self.assertEqual(self.post(f'{base}/api/quit', {'for': '0.9.0'}, {'Origin': 'http://evil.example'})[0], 403)
        self.assertEqual(self.post(f'{base}/api/quit', {'for': '0.10.0'}), (200, {'quit': True}))
        for _ in range(100):
            if ts.local_json(f'{base}/api/version') is None:
                break
            time.sleep(0.05)
        else:
            self.fail('the server still answers')

    def test_a_follower_replaces_an_older_server_and_starts_one_from_the_file(self):
        web, base = self.running()
        port = web.server_address[1]
        with unittest.mock.patch.object(ts.subprocess, 'run') as run:
            web.version = ts.plugin_version()
            ts.ensure_server(port, self.claude)
            self.assertIsNotNone(ts.local_json(f'{base}/api/version'), 'a server of the same version stays')
            web.version = '0.0.1'
            ts.ensure_server(port, self.claude)
        self.assertIsNone(ts.local_json(f'{base}/api/version'), 'an older server made way')
        argv = run.call_args.args[0]
        self.assertEqual((argv[1:2], argv[2], argv[3:]), (['-I'], str(SCRIPT), ['serve', '--detach', '--port', str(port)]))
        self.assertEqual(run.call_args.kwargs['env']['CLAUDE_CONFIG_DIR'], str(self.claude))

    def test_names_in_the_config_pass_the_host_and_origin_checks(self):
        self.fill()
        web, base = self.serve()
        name = 'box.example-tailnet.ts.net'
        self.assertEqual(self.get(f'{base}/api/sessions', host=name)[0], 403)
        (self.claude / 'threads-dir').mkdir(exist_ok=True)
        (self.claude / 'threads-dir' / 'config.json').write_text(json.dumps({'hosts': [name.upper(), 5, '']}))
        self.assertEqual(self.get(f'{base}/api/sessions', host=name)[0], 200)
        self.assertEqual(self.get(f'{base}/api/sessions', host='other.example')[0], 403)
        url = f'{base}/s/{A}/messages'
        for origin in (f'https://{name}', f'https://{name}:8443', base, f'http://localhost:{web.server_address[1]}'):
            self.assertEqual(self.post(url, {'text': 'x'}, {'Origin': origin, 'Host': name})[0], 200, origin)
        for origin in ('https://evil.example', 'http://127.0.0.1:1', f'https://127.0.0.1:{web.server_address[1]}', 'nonsense', f'ftp://{name}'):
            self.assertEqual(self.post(url, {'text': 'x'}, {'Origin': origin})[0], 403, origin)

    def read_event(self, r):
        lines = []
        while True:
            line = r.readline().decode()
            if line.startswith(':') or (line == '\n' and not lines):
                continue
            if line == '\n' and lines:
                return dict(l.rstrip('\n').split(': ', 1) for l in lines)
            lines.append(line)

    def test_the_outbox_sends_each_message_once_per_connection_and_again_after_a_reconnect_until_acked(self):
        web, base = self.serve()
        self.post(f'{base}/s/{A}/messages', {'text': 'one'})
        with urllib.request.urlopen(f'{base}/s/{A}/outbox', timeout=5) as r:
            e = self.read_event(r)
            self.assertEqual((e['id'], json.loads(e['data'])['text']), ('1', 'one'))
            self.post(f'{base}/s/{A}/messages', {'text': 'two'})
            e = self.read_event(r)
            self.assertEqual((e['id'], json.loads(e['data'])['text']), ('2', 'two'))
            self.assertEqual(self.post(f'{base}/s/{A}/outbox/1/ack', {}), (200, {'acked': True}))
        with urllib.request.urlopen(f'{base}/s/{A}/outbox', timeout=5) as r:
            e = self.read_event(r)
            self.assertEqual(e['id'], '2', 'the unacked message comes again, the acked one does not')
            self.assertEqual(self.post(f'{base}/s/{A}/outbox/2/ack', {}), (200, {'acked': True}))
            self.assertEqual(self.post(f'{base}/s/{A}/outbox/2/ack', {}), (200, {'acked': False}))
        self.assertEqual(web.outbox.pending(A), [])
        self.assertEqual(self.post(f'{base}/s/{A}/messages', {'text': 'three'})[1]['id'], 3, 'an id is not reused')
        self.assertEqual(self.get(f'{base}/s/{A}/outbox', host='evil.example')[0], 403)

    def test_an_outbox_stream_does_not_keep_the_server_up(self):
        web, base = self.serve()
        with urllib.request.urlopen(f'{base}/s/{A}/outbox', timeout=5) as r:
            r.readline()
            self.assertEqual(web.clients, 0)

    def test_the_server_stays_while_a_session_with_threads_runs_and_stops_after_the_grace(self):
        self.fill()
        web = ts.Web(0, self.claude)
        web.check_seconds, web.grace_seconds = 0.05, 0.2
        stopped = threading.Thread(target=web.run, daemon=True)
        stopped.start()
        stopped.join(0.6)
        self.assertTrue(stopped.is_alive(), 'a running session keeps the server')
        (self.claude / 'sessions' / f'{os.getpid()}.json').unlink()
        stopped.join(3)
        self.assertFalse(stopped.is_alive(), 'with no running session and no page open, the server stops after the grace')


    def test_the_page_is_read_at_the_start_so_a_removed_folder_still_serves_it(self):
        page = pathlib.Path(self.enterContext(tempfile.TemporaryDirectory())) / 'index.html'
        page.write_text('<!doctype html><title>threads</title>')
        with unittest.mock.patch.object(ts, 'PAGE', page):
            web, base = self.serve()
        page.unlink()
        self.assertEqual(self.get(f'{base}/'), (200, '<!doctype html><title>threads</title>'))
        self.assertEqual(self.get(f'{base}/s/{A}')[0], 200)

    def test_a_page_unread_at_the_start_answers_500(self):
        with unittest.mock.patch.object(ts, 'PAGE', self.claude / 'no-such-page.html'):
            web, base = self.serve()
        self.assertEqual(self.get(f'{base}/')[0], 500)

    def test_a_request_that_fails_answers_500_and_logs_the_error(self):
        self.fill()
        web, base = self.serve()
        with unittest.mock.patch.object(ts.Web, 'listing', side_effect=FileNotFoundError(2, 'No such file or directory')):
            self.assertEqual(self.get(f'{base}/api/sessions')[0], 500)
        log = self.claude / 'threads-dir' / 'requests.log'
        # The server opens the log before it writes the line: wait for the line itself.
        for _ in range(100):
            if log.exists() and log.read_text().endswith('\n'):
                break
            time.sleep(0.02)
        line = json.loads(log.read_text().splitlines()[-1])
        self.assertEqual((line['method'], line['path'], line['code']), ('GET', '/api/sessions', 500))
        self.assertIn('FileNotFoundError', line['error'])
        self.assertEqual(self.get(f'{base}/api/version')[0], 200, 'the server still answers')

    def test_the_server_stops_when_its_folder_no_longer_holds_its_version(self):
        self.fill()
        manifest = pathlib.Path(self.enterContext(tempfile.TemporaryDirectory())) / 'plugin.json'
        manifest.write_text(json.dumps({'version': '1.2.0'}))
        with unittest.mock.patch.object(ts, 'MANIFEST', manifest):
            web = ts.Web(0, self.claude)
            web.check_seconds, web.grace_seconds, web.recheck_seconds = 0.05, 60, 0.3
            stopped = threading.Thread(target=web.run, daemon=True)
            stopped.start()
            stopped.join(0.3)
            self.assertTrue(stopped.is_alive(), 'an unchanged folder keeps the server')
            # A manifest caught mid-write, read again before the server takes it as changed.
            manifest.write_text('{"vers')
            time.sleep(0.1)
            manifest.write_text(json.dumps({'version': '1.2.0'}))
            stopped.join(0.6)
            self.assertTrue(stopped.is_alive(), 'a manifest unreadable for a moment keeps the server')
            manifest.unlink()
            stopped.join(3)
            self.assertFalse(stopped.is_alive(), 'a removed folder stops the server')
            manifest.write_text(json.dumps({'version': '1.2.0'}))
            web = ts.Web(0, self.claude)
            web.check_seconds, web.grace_seconds, web.recheck_seconds = 0.05, 60, 0.05
            stopped = threading.Thread(target=web.run, daemon=True)
            stopped.start()
            manifest.write_text(json.dumps({'version': '1.3.0'}))
            stopped.join(3)
            self.assertFalse(stopped.is_alive(), 'an updated folder stops the server')

    def ask_push(self, base, what, body):
        request = urllib.request.Request(f'{base}/api/push/{what}', data=json.dumps(body).encode(), headers={'Content-Type': 'application/json'})
        try:
            with urllib.request.urlopen(request, timeout=5) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            e.close()
            return e.code, None

    def test_a_browser_subscribes_changes_its_kinds_and_leaves(self):
        self.fill()
        web, base = self.serve()
        web.pushes.post = lambda endpoint: 201
        at = {'endpoint': 'https://push.example.com/a'}
        self.assertEqual(len(self.get(f'{base}/api/push/key')[1]['key']), 87)
        self.assertEqual(self.ask_push(base, 'state', at), (200, None))
        self.assertEqual(self.ask_push(base, 'test', at), (200, None))
        self.assertEqual(self.ask_push(base, 'subscribe', {**at, 'kinds': ['question']}), (200, {'kinds': ['question'], 'error': None}))
        self.assertEqual(self.ask_push(base, 'subscribe', {**at, 'kinds': ['weather']})[0], 400)
        self.assertEqual(self.ask_push(base, 'subscribe', {'endpoint': 'http://127.0.0.1/', 'kinds': []})[0], 400)
        self.assertEqual(self.ask_push(base, 'test', at)[0], 200)
        self.assertEqual([n['kind'] for n in self.ask_push(base, 'take', at)[1]['notices']], ['test'])
        self.assertEqual(self.ask_push(base, 'unsubscribe', at), (200, {'unsubscribed': True}))
        self.assertEqual(self.ask_push(base, 'state', at), (200, None))
        self.assertEqual(self.ask_push(base, 'other', at)[0], 404)

    def test_it_serves_the_service_worker_and_the_manifest(self):
        _, base = self.serve()
        for path, kind in ts.EXTRAS.items():
            with urllib.request.urlopen(base + path, timeout=5) as r:
                self.assertEqual((r.status, r.headers['Content-Type']), (200, kind), path)

    def test_the_manifest_leaves_the_bar_under_an_installed_page_dark_in_dark_mode(self):
        # Chrome on Android paints that bar with the manifest's theme_color, in light and dark mode alike, and
        # with none leaves it to the phone's theme or shows background_color. No page can change it.
        manifest = json.loads((ts.PAGE.parent / 'manifest.webmanifest').read_text())
        self.assertNotIn('theme_color', manifest)
        self.assertIn(f"--page: light-dark(#f7f3ea, {manifest['background_color']});", ts.PAGE.read_text())


class Notified(Folder):
    """Pushes to browsers, against a push service of the test's own."""

    def setUp(self):
        super().setUp()
        self.pushed, self.answers = [], []
        test = self

        class Service(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                test.pushed.append((self.path, dict(self.headers), self.rfile.read(int(self.headers['Content-Length']))))
                self.send_response(test.answers.pop(0) if test.answers else 201)
                self.send_header('Content-Length', '0')
                self.end_headers()

        service = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Service)
        threading.Thread(target=service.serve_forever, kwargs={'poll_interval': 0.05}, daemon=True).start()
        self.addCleanup(service.server_close)
        self.addCleanup(service.shutdown)
        self.service = f'http://127.0.0.1:{service.server_address[1]}'
        self.phone = f'{self.service}/phone'
        self.pushes = ts.Pushes(self.claude / 'threads-dir')

    def rows(self, waiting=(), working=False, background=(), running=True, messages=()):
        """One session, A, as Web.rows gives it."""
        return lambda: {A: ({'name': 'garden', 'running': running, 'working': working, 'background': list(background)},
                            book(thread('beds'), questions=[question(q, 'beds') for q in waiting], messages=list(messages)), 'x')}

    def looks(self, *states):
        for state in states:
            self.pushes.look(self.rows(**state))

    def taken(self, **state):
        return [(n['kind'], n.get('question')) for n in self.pushes.take(self.phone, self.rows(**state))]

    def test_a_question_that_starts_waiting_is_pushed_once_with_no_words_and_a_signature_that_holds(self):
        self.pushes.subscribe(self.phone, ['question', 'finished'], None, self.rows(['q1']))
        self.looks({'waiting': ['q1']})
        self.assertEqual(self.pushed, [], 'what waited before is no news')
        self.looks({'waiting': ['q1', 'q2']}, {'waiting': ['q1', 'q2']})
        self.assertEqual(len(self.pushed), 1)
        path, headers, body = self.pushed[0]
        self.assertEqual((path, body, headers['Topic'], headers['Urgency']), ('/phone', b'', 'threads', 'high'))
        token, key = re.fullmatch(r'vapid t=(\S+), k=(\S+)', headers['Authorization']).groups()
        self.assertEqual(key, self.pushes.public_key())
        head, claims, signature = token.split('.')
        unpack = lambda x: base64.urlsafe_b64decode(x + '=' * (-len(x) % 4))
        self.assertEqual(json.loads(unpack(head)), {'typ': 'JWT', 'alg': 'ES256'})
        self.assertEqual(json.loads(unpack(claims))['aud'], self.service)
        self.assertTrue(time.time() < json.loads(unpack(claims))['exp'] <= time.time() + 24 * 3600)
        raw = unpack(signature)
        self.assertEqual(len(raw), 64)
        ints = [x.lstrip(b'\0') for x in (raw[:32], raw[32:])]
        ints = [b'\0' + x if x[0] & 0x80 else x for x in ints]
        der = b''.join(bytes([2, len(x)]) + x for x in ints)
        sig, pub = self.claude / 'sig', self.claude / 'pub.pem'
        sig.write_bytes(bytes([0x30, len(der)]) + der)
        subprocess.run(['openssl', 'ec', '-in', self.pushes.key, '-pubout', '-out', pub], check=True, capture_output=True)
        subprocess.run(['openssl', 'dgst', '-sha256', '-verify', pub, '-signature', sig], input=f'{head}.{claims}'.encode(), check=True, capture_output=True)
        self.assertEqual([p.stat().st_mode & 0o777 for p in (self.pushes.key, self.pushes.path)], [0o600, 0o600])
        [n] = self.pushes.take(self.phone, self.rows(['q1', 'q2']))
        self.assertEqual((n['question'], n['title'], n['body'], n['url']), ('q2', 'garden', question('q2', 'beds')['text'], f'/s/{A}#/t/beds/q2'))
        self.assertEqual(self.taken(waiting=['q1', 'q2']), [], 'each is given once')

    def test_the_end_of_a_turn_is_pushed_unless_another_turn_follows_or_background_work_is_left(self):
        self.pushes.subscribe(self.phone, ['question', 'finished'], None, self.rows())
        self.looks({'working': True}, {}, {'working': True})
        self.assertEqual(self.pushed, [], 'a queued message started the next turn')
        self.looks({'background': [{'type': 'local_bash'}]}, {'background': [{'type': 'local_bash'}]}, {}, {})
        self.assertEqual(self.pushed, [], 'work left in the background starts a turn when it ends')
        self.looks({'working': True}, {}, {}, {})
        self.assertEqual(len(self.pushed), 1)
        messages = [{'id': 1, 'kind': 'reply', 'text': 'Old.'}, {'id': 2, 'kind': 'reply', 'text': '[[beds]]\n**Planted** the `peas`.'}, {'id': 3, 'kind': 'prompt', 'text': 'Thanks'}]
        [n] = self.pushes.take(self.phone, self.rows(messages=messages))
        self.assertEqual((n['title'], n['body'], n['url']), ('garden: Claude finished', 'Planted the peas.', f'/s/{A}'))
        self.looks({'working': True}, {'running': False}, {'running': False})
        self.assertEqual(len(self.pushed), 1, 'a session that ended did not finish a turn')

    def test_a_finish_is_left_out_while_a_question_of_its_turn_waits(self):
        self.pushes.subscribe(self.phone, ['question', 'finished'], None, self.rows())
        laptop = f'{self.service}/laptop'
        self.pushes.subscribe(laptop, ['finished'], None, self.rows())
        self.looks({'working': True}, {'working': True, 'waiting': ['q1']}, {'waiting': ['q1']}, {'waiting': ['q1']})
        self.assertEqual([p for p, _, _ in self.pushed], ['/phone', '/laptop'], 'one that asked for no questions hears of the finish')
        # Answered while the turn goes on, it no longer stands for the finish.
        self.looks({'working': True}, {'working': True, 'waiting': ['q2']}, {'working': True}, {}, {})
        self.assertEqual(self.taken(), [('finished', None)], 'and the question answered meanwhile is dropped')

    def test_what_no_longer_holds_is_not_shown(self):
        self.pushes.subscribe(self.phone, ['question', 'finished'], None, self.rows())
        self.looks({'waiting': ['q1']}, {'working': True}, {}, {})
        self.assertEqual(self.taken(working=True), [])

    def test_a_server_that_takes_over_tells_what_happened_between(self):
        self.pushes.subscribe(self.phone, ['question'], None, self.rows(['q1']))
        self.pushes = ts.Pushes(self.claude / 'threads-dir')
        self.looks({'waiting': ['q1', 'q2']})
        self.assertEqual((len(self.pushed), self.taken(waiting=['q1', 'q2'])), (1, [('question', 'q2')]))

    def test_a_push_not_taken_is_tried_again_and_a_browser_that_is_gone_is_dropped(self):
        self.pushes.subscribe(self.phone, ['question'], None, self.rows())
        self.answers = [503]
        self.looks({'waiting': ['q1']}, {'waiting': ['q1']})
        self.assertEqual((len(self.pushed), self.pushes.state(self.phone)['error']), (1, 'The push service answered 503'))
        with unittest.mock.patch.object(ts, 'PUSH_RETRY_SECONDS', 0):
            self.looks({'waiting': ['q1']})
        self.assertEqual((len(self.pushed), self.pushes.state(self.phone)['error']), (2, None))
        self.answers = [410]
        self.looks({'waiting': ['q1', 'q2']})
        self.assertIsNone(self.pushes.state(self.phone))

    def test_a_browser_that_changes_its_endpoint_keeps_what_it_asked_for(self):
        self.pushes.subscribe(self.phone, ['finished'], None, self.rows())
        self.assertEqual(self.pushes.subscribe(f'{self.service}/new', None, self.phone, self.rows()), {'kinds': ['finished'], 'error': None})
        self.assertIsNone(self.pushes.state(self.phone))

    def test_only_the_https_url_of_a_public_name_is_an_endpoint(self):
        ok = ts.Pushes.is_endpoint
        self.assertTrue(ok('https://push.example.com/wpush/v2/abc'))
        for bad in (None, 7, '', 'http://push.example.com/a', 'https://localhost/a', 'https://127.0.0.1/a', 'https://[::1]/a',
                    'https://2130706433/a', 'https://0x7f.1/a\n', 'https://me@push.example.com/', 'https://push.example.com:x/'):
            self.assertFalse(ok(bad), bad)


class Relaunch(unittest.TestCase):
    def test_the_command_line_resumes_the_session_with_the_same_flags(self):
        cases = [
            (['claude', '-c'], ['claude']),
            (['claude', '--continue', 'fix the parser', '--model', 'opus'], ['claude', '--model', 'opus']),
            (['claude', '--name', 'parser work', '-r'], ['claude', '--name', 'parser work']),
            (['claude', '--resume', B, '--fork-session'], ['claude']),
            (['claude', '--resume=' + B, '--session-id', B], ['claude']),
            (['claude', 'fix the parser', '--permission-mode', 'auto'], ['claude', '--permission-mode', 'auto']),
            (['/opt/tools/claude', '--plugin-dir', '/scratch/plugin'], ['/opt/tools/claude', '--plugin-dir', '/scratch/plugin']),
            # The versioned file the launcher links to would start the old version.
            (['/scratch/versions/2.1.40', '-c'], ['claude']),
        ]
        for argv, kept in cases:
            with self.subTest(argv=argv):
                self.assertEqual(ts.resume_argv(argv, A), kept + ['--resume', A])

    def test_a_tmux_name_comes_from_the_session_name(self):
        self.assertEqual(ts.tmux_name('parser work: v2.0', A, set()), 'parser-work-v2-0')
        self.assertEqual(ts.tmux_name('parser work', A, {'parser-work', 'parser-work-2'}), 'parser-work-3')
        self.assertEqual(ts.tmux_name(None, A, set()), A[:8])
        self.assertEqual(ts.tmux_name('…', A, set()), A[:8])

    def test_the_installed_version_is_the_versioned_file_claude_links_to(self):
        top = pathlib.Path(self.enterContext(tempfile.TemporaryDirectory()))
        (top / 'versions').mkdir()
        (top / 'bin').mkdir()
        (top / 'versions' / '2.1.41').write_text('')
        (top / 'versions' / '2.1.41').chmod(0o755)
        (top / 'bin' / 'claude').symlink_to(top / 'versions' / '2.1.41')
        self.assertEqual(ts.installed_claude(str(top / 'bin')), '2.1.41')
        (top / 'bin' / 'claude').unlink()
        (top / 'bin' / 'claude').write_text('#!/bin/sh\n')
        (top / 'bin' / 'claude').chmod(0o755)
        self.assertIsNone(ts.installed_claude(str(top / 'bin')), 'a launcher that names no version')

    @unittest.skipUnless(pathlib.Path('/proc/self/cmdline').exists(), 'reads the process from /proc')
    def test_it_waits_for_the_process_to_end_then_starts_the_session_in_tmux(self):
        claude = pathlib.Path(self.enterContext(tempfile.TemporaryDirectory()))
        (claude / 'sessions').mkdir()
        work = claude / 'work'
        work.mkdir()
        fake = claude / 'bin'
        fake.mkdir()
        log = claude / 'tmux.log'
        (fake / 'tmux').write_text(f"""#!/bin/sh
if [ "$1" = list-sessions ]; then echo parser-work; exit 0; fi
printf '%s\\n' "$@" > {log}
""")
        (fake / 'tmux').chmod(0o755)
        env = {'PATH': f'{fake}:/usr/bin:/bin', 'TERM': 'xterm-scratch', 'GHOSTTY_RESOURCES_DIR': '/scratch', 'FOO': 'bar baz'}
        old = subprocess.Popen(['claude', '-c', 'import time; time.sleep(30)', '--name', 'parser work'],
                               executable=sys.executable, cwd=work, env=env)
        self.addCleanup(old.kill)
        start = ts.process_of(old.pid)[2]
        (claude / 'sessions' / f'{old.pid}.json').write_text(json.dumps({'pid': old.pid, 'procStart': start, 'sessionId': A, 'name': 'parser work'}))
        folder = claude / 'threads-dir'
        self.enterContext(unittest.mock.patch.dict(os.environ, {'THREADS_DIR': str(folder)}))
        args = argparse.Namespace(session=A)
        done = {}
        waiter = threading.Thread(target=lambda: done.update(code=ts.relaunch(args, io.StringIO(), claude, wait=10, detach=False)))
        with contextlib.redirect_stderr(io.StringIO()):
            waiter.start()
            until = time.monotonic() + 5
            while not ts.restart_path(A, folder).exists():
                self.assertLess(time.monotonic(), until)
                time.sleep(0.02)
            self.assertEqual(ts.last_restart(A, folder)['state'], 'waiting')
            time.sleep(0.3)
            self.assertFalse(log.exists(), 'nothing starts while the old process runs')
            old.kill()
            old.wait()
            waiter.join(10)
        self.assertEqual(done, {'code': 0})
        self.assertEqual({k: v for k, v in ts.last_restart(A, folder).items() if k != 'at'}, {'state': 'started', 'tmux': 'parser-work-2'})
        argv = log.read_text().splitlines()
        tail = argv[argv.index('--'):]
        self.assertEqual(tail, ['--', 'claude', '--name', 'parser work', '--resume', A])
        self.assertEqual(argv[:6], ['new-session', '-d', '-s', 'parser-work-2', '-c', str(work)])
        flags = {argv[i + 1] for i, a in enumerate(argv[:argv.index('--')]) if a == '-e'}
        self.assertIn('FOO=bar baz', flags)
        self.assertFalse({f for f in flags if f.startswith(('TERM=', 'GHOSTTY_'))}, 'tmux sets the terminal variables anew')

    def test_a_session_that_is_not_running_is_not_restarted(self):
        claude = pathlib.Path(self.enterContext(tempfile.TemporaryDirectory()))
        (claude / 'sessions').mkdir()
        folder = claude / 'threads-dir'
        self.enterContext(unittest.mock.patch.dict(os.environ, {'THREADS_DIR': str(folder)}))
        with contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(ts.relaunch(argparse.Namespace(session=A), io.StringIO(), claude, detach=False), 1)
        self.assertIn('not running', err.getvalue())
        self.assertEqual(ts.last_restart(A, folder)['state'], 'failed')


class Program(unittest.TestCase):
    def test_serve_prints_the_url_and_a_second_start_finds_the_port_taken(self):
        with tempfile.TemporaryDirectory() as claude:
            web = ts.Web(0, pathlib.Path(claude))
            threading.Thread(target=web.serve_forever, kwargs={'poll_interval': 0.05}, daemon=True).start()
            self.addCleanup(web.server_close)
            self.addCleanup(web.shutdown)
            port = str(web.server_address[1])
            out = io.StringIO()
            self.assertEqual(ts.main(['serve', '--port', port, '--detach'], out), 0)
            self.assertEqual(out.getvalue(), f'http://127.0.0.1:{port}/\n')

    def test_port_0_asks_for_any_free_port(self):
        with unittest.mock.patch.dict(os.environ, {'THREADS_PORT': '7402'}):
            self.assertEqual(ts.port_of(argparse.Namespace(port=0)), 0)
            self.assertEqual(ts.port_of(argparse.Namespace(port=None)), 7402)

    def test_the_script_runs_isolated_and_detaches(self):
        with tempfile.TemporaryDirectory() as claude:
            env = {**os.environ, 'CLAUDE_CONFIG_DIR': claude, 'THREADS_PORT': '0'}
            done = subprocess.run([sys.executable, '-I', str(SCRIPT), 'serve', '--port', '0', '--detach'], capture_output=True, text=True, env=env, timeout=20)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertRegex(done.stdout, r'^http://127\.0\.0\.1:\d+/\n$')
            base = done.stdout.strip().rstrip('/')
            try:
                for _ in range(40):
                    if ts.local_json(f'{base}/api/sessions') is not None:
                        break
                    time.sleep(0.1)
                self.assertEqual(ts.local_json(f'{base}/api/sessions'), [])
            finally:
                # Stops the server it started, and waits until it has gone, so that
                # it writes nothing more in the folder being removed.
                ts.local_json(f'{base}/api/quit', {'for': '999999.0.0'})
                for _ in range(40):
                    if ts.local_json(f'{base}/api/version') is None:
                        break
                    time.sleep(0.1)

    def test_follow_prints_each_queued_message_once_and_ack_drops_it(self):
        with tempfile.TemporaryDirectory() as claude:
            claude = pathlib.Path(claude)
            web = ts.Web(0, claude)
            threading.Thread(target=web.serve_forever, kwargs={'poll_interval': 0.05}, daemon=True).start()
            self.addCleanup(web.server_close)
            self.addCleanup(web.shutdown)
            port = web.server_address[1]
            box = ts.Outbox(ts.root(claude))
            box.add(A, 'q3: Postgres')
            box.add(A, 'second')
            box.add(B, 'another session')
            args = ts.parser().parse_args(['follow', A, '--port', str(port)])
            out = io.StringIO()
            self.assertEqual(ts.follow(args, out, claude, once=True), 0)
            printed = [json.loads(l) for l in out.getvalue().splitlines()]
            self.assertEqual([{k: v for k, v in m.items() if k != 'at'} for m in printed], [{'id': 1, 'text': 'q3: Postgres'}, {'id': 2, 'text': 'second'}])
            # A message carries the time it was sent, in milliseconds.
            self.assertEqual([m['at'] for m in printed], [m['at'] for m in box.pending(A)[:2]])
            # Acked, a message is not printed again; one not acked is.
            self.assertEqual(ts.ack(ts.parser().parse_args(['ack', A, '1']), io.StringIO(), claude), 0)
            again = io.StringIO()
            ts.follow(args, again, claude, once=True)
            self.assertEqual([json.loads(l)['id'] for l in again.getvalue().splitlines()], [2])
            # Entries of other kinds print whole, and one ack drops several.
            box.add(A, kind='read', ids=[3])
            box.add(A, kind='draft', question='q3', draft=None)
            more = io.StringIO()
            ts.follow(args, more, claude, once=True)
            self.assertEqual([json.loads(l) for l in more.getvalue().splitlines()],
                             [{'id': 2, 'text': 'second', 'at': printed[1]['at']}, {'id': 3, 'kind': 'read', 'ids': [3]}, {'id': 4, 'kind': 'draft', 'question': 'q3', 'draft': None}])
            ts.ack(ts.parser().parse_args(['ack', A, '2', '3', '4']), io.StringIO(), claude)
            self.assertEqual(box.pending(A), [])
            # claim exits 1 for a message that is gone, unclaim gives a message back.
            box.add(A, 'third')
            self.assertEqual(ts.claim(ts.parser().parse_args(['claim', A, '5']), io.StringIO(), claude), 0)
            self.assertTrue(box.pending(A)[0]['taken'])
            self.assertEqual(ts.claim(ts.parser().parse_args(['unclaim', A, '5']), io.StringIO(), claude), 0)
            self.assertNotIn('taken', box.pending(A)[0])
            self.assertEqual(ts.claim(ts.parser().parse_args(['claim', A, '9']), io.StringIO(), claude), 1)

    def test_follow_and_ack_refuse_what_is_not_a_session_id(self):
        err = io.StringIO()
        with unittest.mock.patch('sys.stderr', err):
            self.assertEqual(ts.main(['ack', '../x', '1'], io.StringIO()), 2)
            self.assertEqual(ts.main(['snap', '../x', '--', 'a.py'], io.StringIO()), 2)
        self.assertIn('not a session id', err.getvalue())

    def test_snap_copies_each_file_by_its_hash_and_says_what_it_could_not_copy(self):
        with tempfile.TemporaryDirectory() as claude, tempfile.TemporaryDirectory() as work:
            claude, work = pathlib.Path(claude), pathlib.Path(work)
            (work / 'new.py').write_text('x = 2\n')
            (work / 'same.py').write_text('x = 2\n')
            (work / 'blob.bin').write_bytes(b'\x00\x01')
            (work / 'latin.txt').write_bytes(b'caf\xe9')
            (work / 'big.txt').write_text('y' * 20)
            (work / 'dir').mkdir()
            stale = ts.root(claude) / 'files' / B
            stale.mkdir(parents=True)
            os.utime(stale, (0, 0))
            out = io.StringIO()
            with contextlib.chdir(work), unittest.mock.patch.object(ts, 'SNAP_MAX', 10):
                args = ['snap', A, '--', 'new.py', str(work / 'same.py'), 'gone.py', 'blob.bin', 'latin.txt', 'big.txt', 'dir', 'new.py']
                self.assertEqual(ts.snap(ts.parser().parse_args(args), out, claude), 0)
            found = json.loads(out.getvalue())
            sha = hashlib.sha256(b'x = 2\n').hexdigest()
            self.assertEqual(found, {'new.py': {'sha': sha, 'size': 6}, str(work / 'same.py'): {'sha': sha, 'size': 6},
                                     'gone.py': {'missing': True}, 'blob.bin': {'binary': True}, 'latin.txt': {'binary': True},
                                     'big.txt': {'large': 20}, 'dir': {'error': 'not a file'}})
            folder = ts.root(claude) / 'files' / A
            self.assertEqual(sorted(p.name for p in folder.iterdir()), [sha])
            self.assertEqual((folder / sha).read_text(), 'x = 2\n')
            # A session that took no snapshot for KEEP_DAYS loses its copies.
            self.assertFalse(stale.exists())

    def test_it_serves_a_snapshot_by_its_hash(self):
        with tempfile.TemporaryDirectory() as claude:
            claude = pathlib.Path(claude)
            web = ts.Web(0, claude)
            threading.Thread(target=web.serve_forever, kwargs={'poll_interval': 0.05}, daemon=True).start()
            self.addCleanup(web.server_close)
            self.addCleanup(web.shutdown)
            base = f'http://127.0.0.1:{web.server_address[1]}/api/s/{A}/file/'
            sha = hashlib.sha256(b'x = 2\n').hexdigest()
            (web.folder / 'files' / A).mkdir(parents=True)
            (web.folder / 'files' / A / sha).write_text('x = 2\n')
            with urllib.request.urlopen(base + sha, timeout=5) as r:
                self.assertEqual((r.status, r.read()), (200, b'x = 2\n'))
            for bad in ('0' * 64, '..%2F..%2Fx', sha.upper()):
                with self.assertRaises(urllib.error.HTTPError) as caught:
                    urllib.request.urlopen(base + bad, timeout=5)
                caught.exception.close()
                self.assertEqual(caught.exception.code, 404)

    def test_a_message_keeps_the_shared_media_it_showed_after_the_file_changes(self):
        with tempfile.TemporaryDirectory() as claude:
            claude = pathlib.Path(claude)
            shared = ts.root(claude) / 'shared' / A
            (shared / 'charts').mkdir(parents=True)
            chart = shared / 'charts' / 'run one.png'
            first, second = b'\x89PNG first' + bytes(range(256)), b'\x89PNG second'
            chart.write_bytes(first)
            (shared / 'big.webm').write_bytes(b'x' * 20)

            def snap(*paths):
                out = io.StringIO()
                self.assertEqual(ts.snap(ts.parser().parse_args(['snap', A, '--', *paths]), out, claude), 0)
                return json.loads(out.getvalue())

            shown = snap('shared:charts/run%20one.png', 'shared:big.webm', 'shared:gone.png', 'shared:../x.png', 'shared:charts')
            sha1 = hashlib.sha256(first).hexdigest()
            self.assertEqual(shown, {'shared:charts/run%20one.png': {'sha': sha1, 'size': len(first)},
                                     'shared:big.webm': {'sha': hashlib.sha256(b'x' * 20).hexdigest(), 'size': 20},
                                     'shared:gone.png': {'missing': True}, 'shared:../x.png': {'error': 'outside'},
                                     'shared:charts': {'error': 'not a file'}})
            # Claude writes the changed chart under the same name, in place (opened with truncate), and shows it
            # again.
            with open(chart, 'wb') as f:
                f.write(second)
            sha2 = hashlib.sha256(second).hexdigest()
            self.assertEqual(snap('shared:charts/run one.png'), {'shared:charts/run one.png': {'sha': sha2, 'size': len(second)}})

            web = ts.Web(0, claude)
            threading.Thread(target=web.serve_forever, kwargs={'poll_interval': 0.05}, daemon=True).start()
            self.addCleanup(web.server_close)
            self.addCleanup(web.shutdown)
            base = f'http://127.0.0.1:{web.server_address[1]}/api/s/{A}/media/'

            def get(path, headers=None):
                try:
                    with urllib.request.urlopen(urllib.request.Request(base + path, headers=headers or {}), timeout=5) as r:
                        return r.status, r.headers, r.read()
                except urllib.error.HTTPError as e:
                    with e:
                        return e.code, e.headers, e.read()

            # The first message's copy still holds the first bytes, typed by its name, and never changes.
            status, headers, body = get(f'{sha1}/run%20one.png')
            self.assertEqual((status, body), (200, first))
            self.assertEqual(headers['Content-Type'], 'image/png')
            self.assertEqual(headers['Cache-Control'], 'public, max-age=31536000, immutable')
            self.assertEqual(headers['X-Content-Type-Options'], 'nosniff')
            self.assertEqual(get(f'{sha2}/run%20one.png')[2], second)
            status, headers, body = get(f'{sha1}/clip.webm', {'Range': 'bytes=0-4'})
            self.assertEqual((status, headers['Content-Type'], headers['Content-Range'], body),
                             (206, 'video/webm', f'bytes 0-4/{len(first)}', first[:5]))
            # A name the page draws as no image is sent as a download.
            self.assertIn('attachment', get(f'{sha1}/page.html')[1]['Content-Disposition'])
            for bad in (f'{"0" * 64}/x.png', f'{sha1.upper()}/x.png', f'{sha1}'):
                self.assertEqual(get(bad)[0], 404)

    def test_a_copy_is_a_reflink_where_the_filesystem_makes_one_else_a_copy_and_never_shares_a_rewrite(self):
        with tempfile.TemporaryDirectory() as work:
            work = pathlib.Path(work)
            src, data = work / 'a.bin', bytes(range(256)) * 300
            src.write_bytes(data)
            for clones in (True, False):
                dst = work / f'b-{clones}.bin'
                real = fcntl.ioctl

                def ioctl(fd, request, arg, *rest):
                    if request == ts.FICLONE and not clones:
                        raise OSError(errno.EOPNOTSUPP, 'Operation not supported')
                    return real(fd, request, arg, *rest)

                with unittest.mock.patch.object(ts.fcntl, 'ioctl', ioctl), open(src, 'rb') as s, open(dst, 'wb') as d:
                    ts.clone_or_copy(s, d)
                self.assertEqual(dst.read_bytes(), data)
                self.assertNotEqual(os.stat(dst).st_ino, os.stat(src).st_ino)
            # A rewrite of the file in place, opened with truncate as most writers open it, leaves the copies
            # as they were.
            with open(src, 'wb') as f:
                f.write(b'changed')
            self.assertEqual((work / 'b-False.bin').read_bytes(), data)
            self.assertEqual((work / 'b-True.bin').read_bytes(), data)

    def test_shared_makes_the_session_folder_prints_it_and_drops_old_ones_no_live_process_runs(self):
        with tempfile.TemporaryDirectory() as claude:
            claude = pathlib.Path(claude)
            (claude / 'sessions').mkdir()
            folder = ts.root(claude) / 'shared'
            for s in (B, C):
                (folder / s).mkdir(parents=True)
                os.utime(folder / s, (0, 0))
            pid, start = process_now()
            (claude / 'sessions' / f'{pid}.json').write_text(json.dumps({'pid': pid, 'procStart': start, 'sessionId': C}))
            out = io.StringIO()
            self.assertEqual(ts.shared(ts.parser().parse_args(['shared', A]), out, claude), 0)
            self.assertEqual(out.getvalue(), f'{(folder / A).resolve()}\n')
            self.assertTrue((folder / A).is_dir())
            # B's folder is old and no process runs B; C's is old, but C runs.
            self.assertFalse((folder / B).exists())
            self.assertTrue((folder / C).exists())
        err = io.StringIO()
        with unittest.mock.patch('sys.stderr', err):
            self.assertEqual(ts.main(['shared', '../x'], io.StringIO()), 2)

    def test_book_writes_the_book_from_stdin_in_one_step_and_drops_books_no_save_touched_in_a_month(self):
        with tempfile.TemporaryDirectory() as claude:
            claude = pathlib.Path(claude)
            folder = ts.root(claude) / 'books'
            folder.mkdir(parents=True)
            (folder / f'{B}.json').write_text('{}')
            os.utime(folder / f'{B}.json', (0, 0))
            out = io.StringIO()
            kept = book(thread('plan', events=[event('status', 5, detail='Writing \u00e9')]))
            stdin = io.BytesIO(json.dumps(kept).encode())
            self.assertEqual(ts.book(ts.parser().parse_args(['book', A]), out, claude, stdin), 0)
            path = folder / f'{A}.json'
            self.assertEqual(out.getvalue(), f'{path}\n')
            text = path.read_text()
            self.assertTrue(text.isascii())
            self.assertEqual((json.loads(text)['session'], json.loads(text)['book']), (A, kept))
            self.assertFalse((folder / f'{B}.json').exists())
            out = io.StringIO()
            self.assertEqual(ts.book(ts.parser().parse_args(['book', C, '--path']), out, claude), 0)
            self.assertEqual(out.getvalue(), f'{folder / f"{C}.json"}\n')
            self.assertFalse((folder / f'{C}.json').exists())
            err = io.StringIO()
            with unittest.mock.patch('sys.stderr', err):
                self.assertEqual(ts.book(ts.parser().parse_args(['book', A]), io.StringIO(), claude, io.BytesIO(b'[1]')), 2)
                with unittest.mock.patch.object(ts, 'BOOK_MAX', 10):
                    self.assertEqual(ts.book(ts.parser().parse_args(['book', A]), io.StringIO(), claude,
                                             io.BytesIO(json.dumps(kept).encode())), 3)
            self.assertEqual(json.loads(path.read_text())['book'], kept)

    def test_it_serves_the_shared_folder_and_nothing_outside_it(self):
        with tempfile.TemporaryDirectory() as claude, tempfile.TemporaryDirectory() as elsewhere:
            claude, elsewhere = pathlib.Path(claude), pathlib.Path(elsewhere)
            web = ts.Web(0, claude)
            threading.Thread(target=web.serve_forever, kwargs={'poll_interval': 0.05}, daemon=True).start()
            self.addCleanup(web.server_close)
            self.addCleanup(web.shutdown)
            base = f'http://127.0.0.1:{web.server_address[1]}/api/s/{A}'
            own = web.folder / 'shared' / A
            (own / 'report').mkdir(parents=True)
            (own / 'report' / 'summary.md').write_text('# Totals\n')
            (own / 'report' / 'chart.svg').write_text('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
            (own / 'report' / 'page.html').write_text('<script>alert(1)</script>')
            (own / 'blob.bin').write_bytes(b'\x00\x01')
            (own / 'big.txt').write_text('y' * 20)
            (own / 'report' / 'clip.webm').write_bytes(bytes(range(100)))
            (elsewhere / 'secret.txt').write_text('private')
            (own / 'out').symlink_to(elsewhere)
            (own / 'leak.txt').symlink_to(elsewhere / 'secret.txt')
            (own / 'report' / 'self.md').symlink_to(own / 'report' / 'summary.md')

            def get(path, headers=None):
                try:
                    with urllib.request.urlopen(urllib.request.Request(base + path, headers=headers or {}), timeout=5) as r:
                        return r.status, dict(r.headers), r.read()
                except urllib.error.HTTPError as e:
                    with e:
                        return e.code, dict(e.headers), e.read()

            with unittest.mock.patch.object(ts, 'SHOW_MAX', 10):
                status, _, body = get('/shared')
                listing = json.loads(body)
                # Folders first; the symlinks that lead out are left out, one that stays inside is kept.
                self.assertEqual((status, [(e['name'], e['kind']) for e in listing['entries']]),
                                 (200, [('report', 'dir'), ('big.txt', 'file'), ('blob.bin', 'file')]))
                self.assertEqual([e['name'] for e in json.loads(get('/shared/report/')[2])['entries']],
                                 ['chart.svg', 'clip.webm', 'page.html', 'self.md', 'summary.md'])
                # A video is a video, however big, never a large text file.
                self.assertEqual(json.loads(get('/shared/report/clip.webm')[2])['type'], 'video')
                self.assertEqual(json.loads(get('/shared/report/summary.md')[2])['text'], '# Totals\n')
                self.assertEqual(json.loads(get('/shared/report/self.md')[2])['text'], '# Totals\n')
                self.assertEqual(json.loads(get('/shared/blob.bin')[2])['type'], 'binary')
                # A big text file waits for the person to ask for it.
                self.assertEqual(json.loads(get('/shared/big.txt')[2])['type'], 'large')
                self.assertEqual(json.loads(get('/shared/big.txt?full=1')[2])['text'], 'y' * 20)
            self.assertEqual(json.loads(get('/shared/report/chart.svg')[2])['type'], 'image')
            self.assertEqual(get('/shared/nothing.md')[0], 404)
            # Out of the folder: by .., by an encoded separator or NUL, by an empty segment, by a symlink.
            for bad in ('/shared/..', '/shared/report/../..', '/shared/%2E%2E', '/shared/..%2F..%2Fx', '/shared/%2Fetc%2Fpasswd',
                        '/shared//etc/passwd', '/shared/a%00b', '/shared/out', '/shared/out/secret.txt', '/shared/leak.txt',
                        '/raw/leak.txt', '/raw/out/secret.txt', '/raw/..%2F..%2Fx'):
                status, _, body = get(bad)
                self.assertEqual(status, 403, bad)
                self.assertNotIn(b'private', body)
            # A file sent as itself can run nothing: an image as an image, anything else as a download,
            # each under a policy that sandboxes it.
            status, headers, body = get('/raw/report/chart.svg')
            self.assertEqual((status, headers['Content-Type'], headers.get('Content-Disposition')), (200, 'image/svg+xml', None))
            for path, kind in (('/raw/report/page.html', 'application/octet-stream'), ('/raw/report/chart.svg?download=1', 'image/svg+xml')):
                status, headers, _ = get(path)
                self.assertEqual((status, headers['Content-Type']), (200, kind))
                self.assertTrue(headers['Content-Disposition'].startswith('attachment; '))
            for path in ('/raw/report/chart.svg', '/raw/report/page.html'):
                _, headers, _ = get(path)
                self.assertTrue(headers['Content-Security-Policy'].startswith('sandbox;'))
                self.assertEqual((headers['X-Content-Type-Options'], headers['Cross-Origin-Resource-Policy']), ('nosniff', 'same-origin'))
            self.assertEqual(get('/raw/report')[0], 404)
            # A video plays in the page, and its player asks for the bytes it needs: a range from a byte on,
            # between two, or the last few.
            status, headers, body = get('/raw/report/clip.webm')
            self.assertEqual((status, headers['Content-Type'], headers.get('Content-Disposition'), headers['Accept-Ranges'], body),
                             (200, 'video/webm', None, 'bytes', bytes(range(100))))
            for asked, part, said in (('bytes=10-19', range(10, 20), 'bytes 10-19/100'), ('bytes=90-', range(90, 100), 'bytes 90-99/100'),
                                      ('bytes=-5', range(95, 100), 'bytes 95-99/100'), ('bytes=95-500', range(95, 100), 'bytes 95-99/100')):
                status, headers, body = get('/raw/report/clip.webm', {'Range': asked})
                self.assertEqual((status, headers['Content-Range'], headers['Content-Length'], body), (206, said, str(len(part)), bytes(part)), asked)
            status, headers, _ = get('/raw/report/clip.webm', {'Range': 'bytes=100-'})
            self.assertEqual((status, headers['Content-Range']), (416, 'bytes */100'))
            # A header it does not read, such as several ranges, gets the whole file.
            self.assertEqual(get('/raw/report/clip.webm', {'Range': 'bytes=0-1,5-6'})[:3:2], (200, bytes(range(100))))
            # Another name than the server's own is refused, as everywhere.
            request = urllib.request.Request(base + '/raw/report/summary.md', headers={'Host': 'evil.example'})
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(request, timeout=5)
            caught.exception.close()
            self.assertEqual(caught.exception.code, 403)


    def test_it_serves_the_session_folder_and_what_claude_named_outside_it_one_level_deep(self):
        with tempfile.TemporaryDirectory() as claude, tempfile.TemporaryDirectory() as disk:
            claude, disk = pathlib.Path(claude), pathlib.Path(os.path.realpath(disk))
            project, out = disk / 'project', disk / 'out'
            (project / 'src' / 'deep').mkdir(parents=True)
            (project / 'src' / 'deep' / 'a.py').write_text('x = 1\n')
            (project / '.env').write_text('TOKEN=private')
            (project / '.git').mkdir()
            (project / '.git' / 'config').write_text('private')
            (out / 'logs' / 'old').mkdir(parents=True)
            (out / 'logs' / 'run.log').write_text('ok\n')
            (out / 'logs' / 'old' / 'first.log').write_text('private')
            (out / 'logs' / 'id_ed25519').write_text('private')
            (out / 'note.txt').write_text('a note\n')
            (out / 'other.txt').write_text('private')
            (out / 'ln').symlink_to(project / 'src')
            (project / 'escape').symlink_to(out / 'other.txt')
            rows = claude / 'projects' / '-project'
            rows.mkdir(parents=True)
            (rows / f'{A}.jsonl').write_text(json.dumps({'type': 'user', 'cwd': str(project)}) + '\n')

            def snap(*paths):
                found = io.StringIO()
                self.assertEqual(ts.snap(ts.parser().parse_args(['snap', A, '--', *paths]), found, claude), 0)
                return json.loads(found.getvalue())

            # Claude named a folder and a file outside the project, one with a line, a file that is not there and
            # a refused name; only what is there and not refused is granted.
            named = snap(f'local:{out}/logs/', f'local:{out}/note.txt:3', f'local:{out}/none.txt', f'local:{project}/.env')
            self.assertEqual(named, {f'local:{out}/logs/': {'local': str(out / 'logs'), 'dir': True},
                                     f'local:{out}/note.txt:3': {'local': str(out / 'note.txt'), 'dir': False, 'line': 3}})
            self.assertEqual(ts.read_grants(ts.root(claude), A), {'files': [str(out / 'note.txt')], 'dirs': [str(out / 'logs')]})
            # A relative path is read from the working directory, and when nothing is there, from the folder the
            # session started in.
            with contextlib.chdir(project / 'src'):
                self.assertEqual(snap('local:deep/a.py:1', 'local:src/deep/a.py', 'local:nowhere/a.py'),
                                 {'local:deep/a.py:1': {'local': str(project / 'src' / 'deep' / 'a.py'), 'dir': False, 'line': 1},
                                  'local:src/deep/a.py': {'local': str(project / 'src' / 'deep' / 'a.py'), 'dir': False}})
            # Naming them again grants nothing more.
            snap(f'local:{out}/logs', f'local:{out}/note.txt', f'local:{project}/src/deep/a.py')
            self.assertEqual(ts.read_grants(ts.root(claude), A),
                             {'files': [str(out / 'note.txt'), str(project / 'src' / 'deep' / 'a.py')], 'dirs': [str(out / 'logs')]})

            web = ts.Web(0, claude)
            threading.Thread(target=web.serve_forever, kwargs={'poll_interval': 0.05}, daemon=True).start()
            self.addCleanup(web.server_close)
            self.addCleanup(web.shutdown)
            base = f'http://127.0.0.1:{web.server_address[1]}/api/s/{A}'

            def get(path):
                try:
                    with urllib.request.urlopen(base + urllib.parse.quote(path), timeout=5) as r:
                        return r.status, dict(r.headers), r.read()
                except urllib.error.HTTPError as e:
                    with e:
                        return e.code, dict(e.headers), e.read()

            # The project, whole, but for refused names.
            listing = json.loads(get(f'/local{project}')[2])
            self.assertEqual((listing['root'], [(e['name'], e['open']) for e in listing['entries']]),
                             (str(project), [('.git', False), ('src', True), ('.env', False), ('escape', False)]))
            found = json.loads(get(f'/local{project}/src/deep/a.py')[2])
            self.assertEqual((found['text'], found['path'], found['root']), ('x = 1\n', str(project / 'src' / 'deep' / 'a.py'), str(project)))
            self.assertEqual(get(f'/local-raw{project}/src/deep/a.py')[2], b'x = 1\n')
            # The named folder and the files directly in it; its subfolder is listed but not opened.
            listing = json.loads(get(f'/local{out}/logs')[2])
            self.assertEqual((listing['root'], [(e['name'], e['kind'], e['open']) for e in listing['entries']]),
                             (str(out / 'logs'), [('old', 'dir', False), ('id_ed25519', 'file', False), ('run.log', 'file', True)]))
            self.assertEqual(json.loads(get(f'/local{out}/logs/run.log')[2])['root'], str(out / 'logs'))
            self.assertEqual(json.loads(get(f'/local{out}/note.txt')[2])['text'], 'a note\n')
            # A symlink is followed to where it leads, and judged there.
            self.assertEqual(json.loads(get(f'/local{out}/ln/deep/a.py')[2])['root'], str(project))
            self.assertEqual(get(f'/local{out}/none.txt')[0], 403)
            for bad in (f'{out}', f'{out}/other.txt', f'{out}/logs/old', f'{out}/logs/old/first.log', f'{out}/logs/id_ed25519',
                        f'{project}/.env', f'{project}/.git/config', f'{project}/escape', f'{project}/../out/other.txt', '/etc/passwd'):
                for how in ('/local', '/local-raw'):
                    status, _, body = get(how + bad)
                    self.assertEqual(status, 403, how + bad)
                    self.assertNotIn(b'private', body)
            # A file's own bytes run nothing here either.
            _, headers, _ = get(f'/local-raw{out}/note.txt')
            self.assertTrue(headers['Content-Disposition'].startswith('attachment; '))
            self.assertTrue(headers['Content-Security-Policy'].startswith('sandbox;'))

class TestsShareNothing(unittest.TestCase):
    """Suites run at once in several clones, so a test may use no fixed port and
    may signal only a process it started."""

    def test_no_test_binds_a_fixed_port_or_signals_by_port(self):
        here = pathlib.Path(__file__).resolve().parent
        banned = re.compile(r"os\.kill\(|\['ss'|'--port', '[1-9]|Web\([1-9]")
        found = [f'{p.name}:{n}: {line.strip()}'
                 for p in sorted(here.glob('test_*.py'))
                 for n, line in enumerate(p.read_text().splitlines(), 1)
                 if banned.search(line) and 'banned = ' not in line]
        self.assertEqual(found, [])


if __name__ == '__main__':
    unittest.main()
