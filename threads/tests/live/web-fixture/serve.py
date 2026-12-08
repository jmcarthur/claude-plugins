#!/usr/bin/env python3
"""Serve the web page against invented sessions, to look at it without a real Claude Code session.

  python3 -I threads/tests/live/web-fixture/serve.py [--port 7499] [--keep DIR] [--large]

It builds a scratch Claude Code folder holding three invented sessions (the first has every kind of thread and
question card; the other two only need to appear on the entry page), runs `threads-server serve` on the port
against it, prints the entry page's URL and the first session's, and stops the server and removes the folder
when interrupted. The times are relative to now, so the ages look right whenever it runs.

--large makes the first session a long, busy one: a book of a few megabytes (LARGE_THREADS threads of
invented filler) and a transcript of tens of megabytes, which grows by a row every APPEND_SECONDS while it
serves, as a working session's does. send_check.mjs, beside this file, times the page against it.
"""
import argparse
import hashlib
import json
import os
import pathlib
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

ROOT = pathlib.Path(__file__).resolve().parents[3]
SERVER = ROOT / 'bin' / 'threads-server'
# The first session runs the server's own version; the second, not running, named an older one.
VERSION = json.loads((ROOT / '.claude-plugin' / 'plugin.json').read_text())['version']
A, B, C = 'a1b2c3d4-e5f6-4000-8000-000000000001', '3f2a9c1e-7b4d-4000-8000-000000000002', '9e8d7c6b-5a4f-4000-8000-000000000003'

NOW = int(time.time() * 1000)
MIN = 60_000


def ago(minutes):
    return NOW - int(minutes * MIN)


# Two versions of one file for the diff-files block, as the hooks would have copied them: by sha256.
OLD_FILE = ''.join(f'def step_{i}(rows):\n    return [r for r in rows if r]\n\n' for i in range(30))
NEW_FILE = OLD_FILE.replace('def step_4(rows):\n    return [r for r in rows if r]', 'def step_4(rows, strict=False):\n    if strict:\n        rows = [r.strip() for r in rows]\n    return [r for r in rows if r]').replace('def step_22(rows):\n    return [r for r in rows if r]\n\n', '')
SNAPS = {hashlib.sha256(t.encode()).hexdigest(): t for t in (OLD_FILE, NEW_FILE)}


def snap(text):
    return {'sha': hashlib.sha256(text.encode()).hexdigest(), 'size': len(text.encode())}


class Entries:
    """Hands out the ids that order everything that happens in a session."""

    def __init__(self):
        self.next = 1

    def take(self):
        n = self.next
        self.next += 1
        return n


def build():
    ids = Entries()
    threads, messages, questions = {}, [], {}

    def thread(id, title, minutes, summary='', state=None, status='open', outcome=None):
        t = {'id': id, 'title': title, 'summary': summary, 'status': status, 'createdAt': ago(minutes), 'updatedAt': ago(minutes), 'touchedTurn': 1, 'events': []}
        if state:
            t['state'] = state
        if outcome:
            t['outcome'] = outcome
        threads[id] = t
        return t

    def event(thread, kind, minutes, detail=None, question=None, read=None):
        e = {'id': ids.take(), 'kind': 'event', 'event': kind, 'at': ago(minutes)}
        if detail is not None:
            e['detail'] = detail
        if question:
            e['question'] = question
        if read is not None:
            e['read'] = read
        threads[thread]['events'].append(e)
        threads[thread]['updatedAt'] = max(threads[thread]['updatedAt'], e['at'])
        return e

    def message(kind, minutes, text, held, home=None, sub=None, read=None, uuid=None, filed=None):
        m = {'id': ids.take(), 'kind': kind, 'text': text, 'at': ago(minutes), 'threads': held, 'home': home or held[:1]}
        if sub:
            m['sub'] = sub
        if read is not None:
            m['read'] = read
        if uuid:
            m['uuid'] = uuid
        if filed:
            m['filedAt'] = {k: ago(v) for k, v in filed.items()}
        messages.append(m)
        for h in held:
            threads[h]['updatedAt'] = max(threads[h]['updatedAt'], m['at'])
        return m

    def question(id, thread, text, minutes, **more):
        q = {'id': id, 'thread': thread, 'text': text, 'status': 'open', 'askedAt': ago(minutes), **more}
        questions[id] = q
        return q

    thread('main', 'Session', 300)
    thread('parser', 'CSV parser drops quoted newlines', 120, 'Find why quoted newlines split rows and fix it.', state='Testing the fix')
    thread('flaky-ci', 'Flaky integration test on CI', 70, 'Find the commit that made the test flaky.', state='Bisecting 14 commits')
    # ---- db-choice: a choice on its third version, an unsent pick from the first, a free-text question
    db = thread('db-choice', 'Database for the job queue', 180, 'Pick the store behind the new job queue. Done when one is chosen and the migration plan is written.')
    event('db-choice', 'opened', 180)
    message('reply', 178, 'The queue needs at-least-once delivery and has to survive a restart. Three stores fit what the repo already uses.', ['db-choice'], uuid='u-dbc-1', read=True)
    event('db-choice', 'renamed', 174, 'Database for the job queue')
    event('db-choice', 'summary', 174, db['summary'])
    event('db-choice', 'status', 174, 'Comparing options')
    message('reply', 160, 'The importer writes its jobs one row at a time and never deletes them, which matters for whichever queue we pick.', ['db-choice', 'parser'], home=['db-choice'], uuid='u-dbc-2', filed={'db-choice': 40})
    event('db-choice', 'asked', 150, 'Which store should the job queue use?', 'q3', read=True)
    message('prompt', 140, 'Whatever we pick has to survive a restart.', ['main', 'db-choice'], home=['main'])
    message('prompt', 130, '[[q3]] Does SQLite cope if we run two workers?', ['db-choice'], sub=['q3'])
    message('reply', 118, 'Not well: one writer at a time, so the second worker waits on a lock. The importer already keeps its jobs in Postgres, so I now recommend Postgres.', ['db-choice'], sub=['q3'], uuid='u-dbc-3', read=True)
    event('db-choice', 'revised', 118, 'Reworded; recommendation SQLite → Postgres; SQLite notes the single writer.', 'q3', read=True)
    message('prompt', 110, '[[q3]] What about Redis? We already run it in staging.', ['db-choice'], sub=['q3'])
    message('reply', 100, 'Only in staging. Production has none, so it would still be a new service to run and back up.', ['db-choice'], sub=['q3'], uuid='u-dbc-4', read=True)
    message('prompt', 75, '[[q3]] Could SQLite work if we only ever run one worker?', ['db-choice'], sub=['q3'])
    message('reply', 64, "Yes, for now. I've said so on the SQLite option. Postgres stays my pick if you expect to add workers.", ['db-choice'], sub=['q3'], uuid='u-dbc-5')
    event('db-choice', 'revised', 64, 'SQLite now says it fits while you run one worker.', 'q3')
    message('reply', 66, 'While fixing [[parser]] I found the importer already writes its jobs into a Postgres table, `import_jobs`. If you pick Postgres in q3, the notes should mention the new table. The fix itself lands with #212.', ['db-choice', 'parser'], home=['parser'], uuid='u-dbc-6', read=True)
    event('db-choice', 'note', 63, 'import_jobs holds 1.2M rows and nothing cleans it up')
    event('db-choice', 'asked', 60, 'What should the new jobs table be called?', 'q6')
    message('reply', 55, "While you decide, I've sketched both migrations in `docs/queue-options.md`, so either answer can land quickly.", ['db-choice'], uuid='u-dbc-7')
    pg = '```sql\nCREATE TABLE jobs (\n  id        bigserial PRIMARY KEY,\n  payload   jsonb NOT NULL,\n  state     text DEFAULT \'ready\'\n);\nSELECT id FROM jobs WHERE state = \'ready\'\nFOR UPDATE SKIP LOCKED LIMIT 10;\n```'
    sqlite = 'PRAGMA journal_mode = WAL;\nCREATE TABLE jobs (\n  id       INTEGER PRIMARY KEY,\n  payload  TEXT NOT NULL,\n  state    TEXT DEFAULT \'ready\'\n);'
    redis = "XGROUP CREATE jobs workers $ MKSTREAM\nXADD jobs * kind import payload '{...}'\nXREADGROUP GROUP workers w1 COUNT 10 STREAMS jobs >"
    question('q3', 'db-choice', 'Which database should back the job queue?', 150, revision=2, revisedAt=ago(64),
             changed='SQLite now says it fits while you run one worker.',
             context='Jobs are small JSON payloads and have to survive a restart. The importer already keeps its jobs in Postgres, in `import_jobs`.\n\nYou said you may add workers later; with one worker, any of the three works.',
             options=[{'label': 'Postgres', 'description': "Reuse the importer's cluster; scales out to more workers.", 'preview': pg, 'recommended': True},
                      {'label': 'SQLite', 'description': 'Fine while you run one worker; move later if you scale out.', 'preview': sqlite},
                      {'label': 'Redis', 'description': 'Fastest, but a new service to run and back up.', 'preview': redis}],
             versions=[{'text': 'Which store should the job queue use?', 'context': 'Jobs are small JSON payloads and have to survive a restart.', 'at': ago(150),
                        'options': [{'label': 'Postgres', 'description': 'Reuse the existing cluster.', 'preview': pg}, {'label': 'SQLite', 'description': 'Zero ops; fine for a light queue.', 'preview': sqlite, 'recommended': True}, {'label': 'Redis', 'description': 'Fastest; needs a new service.', 'preview': redis}]},
                       {'text': 'Which database should back the job queue?', 'context': 'Jobs are small JSON payloads and have to survive a restart. The importer already keeps its jobs in Postgres.', 'at': ago(118), 'changed': 'Reworded; recommendation SQLite → Postgres; SQLite notes the single writer.',
                        'options': [{'label': 'Postgres', 'description': "Reuse the importer's cluster; SKIP LOCKED handles concurrent workers.", 'preview': pg, 'recommended': True}, {'label': 'SQLite', 'description': 'Zero ops, but one writer at a time.', 'preview': sqlite}, {'label': 'Redis', 'description': 'Fastest, but a new service to run and back up.', 'preview': redis}]}])
    question('q6', 'db-choice', 'What should the new jobs table be called?', 60, context='It will hold every background job, not just imports. `import_jobs` stays as it is for now.')
    event('db-choice', 'status', 59, 'Waiting on q3, q6', read=True)
    # ---- release-notes: a plain choice
    thread('release-notes', 'Release notes for v2.4', 100, 'Draft the notes for v2.4. Done when they are in CHANGELOG.md.')
    event('release-notes', 'opened', 100)
    message('reply', 95, 'The v2.4 notes are in `CHANGELOG.md`, breaking changes first.', ['release-notes'], uuid='u-rn-1')
    message('prompt', 92, 'Keep the notes short, people skim them. Lead with breaking changes.', ['release-notes'])
    event('release-notes', 'asked', 90, 'Which sections go in the v2.4 notes?', 'q4')
    # A long card with an unread message in its discussion: on a short window the message sits below
    # the card's head, out of view when the card's top is.
    message('prompt', 50, '[[q4]] Do the migration notes count as breaking changes?', ['release-notes'], sub=['q4'], read=True)
    message('reply', 45, 'Yes: anyone upgrading from v2.3 has to run them, so they go first, under Breaking changes.', ['release-notes'], sub=['q4'], uuid='u-rn-2')
    question('q4', 'release-notes', 'Which sections go in the v2.4 notes?', 90, context='The changelog has four sections today: Breaking changes, Features, Fixes and Internal.\n\n'
             + '\n'.join(f'- {line}' for line in ['Breaking changes: the config file moves to `acme.toml`; the `--legacy` flag is gone.',
                                                    'Features: scheduled jobs, a `retry` command, and JSON logs.',
                                                    'Fixes: eleven, most of them in the CSV importer.',
                                                    'Internal: the build moved to the new runner; no user-visible change.'])
             + '\n\nReaders mostly come from the upgrade guide, which links here, so the notes can stay short if the guide covers the rest.',
             options=[{'label': 'Breaking changes only', 'description': 'Shortest; links to the full changelog.', 'recommended': True}, {'label': 'Breaking changes and features', 'description': 'What most readers look for.'}, {'label': 'Everything', 'description': 'Every section, as in the changelog; [[publish]] then waits for q4 and the [guide](https://example.com/upgrade).'}])
    # ---- publish: a checklist of to-dos, and an answer on its way
    thread('publish', 'Publish v2.4 to npm', 80, 'Cut the release. Done when the package is on the registry.')
    event('publish', 'opened', 80)
    event('publish', 'asked', 78, 'What is left for you to do?', 'q5', read=True)
    question('q5', 'publish', 'What is left for you to do?', 78, multiSelect=True, context='I cannot do these from here.',
             options=[{'label': 'Log in to npm', 'description': 'Run `npm login` in the repo and finish the browser step.', 'recommended': True}, {'label': 'Approve the changelog', 'description': 'Read `CHANGELOG.md` and say if anything should change.', 'recommended': True}, {'label': 'Tag the release', 'description': 'Run `git tag v2.4 && git push --tags`.'}])
    event('publish', 'asked', 70, 'Which dist-tag should it publish under?', 'q10', read=True)
    question('q10', 'publish', 'Which dist-tag should it publish under?', 70, onItsWay=True, sent={'text': 'next', 'at': ago(1), 'picks': ['next']},
             options=[{'label': 'latest', 'description': 'What `npm install` picks by default.'}, {'label': 'next', 'description': 'Opt-in testing channel.', 'recommended': True}])
    # ---- parser: Claude is working; an unread reply; a retracted question
    event('parser', 'opened', 120)
    message('reply', 110, 'Reproduced: a quoted field with a line break becomes two rows.', ['parser'], uuid='u-pa-1', read=True)
    event('parser', 'asked', 100, 'Should the parser keep a lone carriage return as a line break?', 'q7', read=True)
    question('q7', 'parser', 'Should the parser keep a lone carriage return as a line break?', 100, status='retracted', resolution='Not needed: the fix covers it either way.')
    event('parser', 'retracted', 85, 'Not needed: the fix covers it either way.', 'q7')
    fix = ('diff --git a/src/csv/tokenizer.py b/src/csv/tokenizer.py\n'
           'index 3c1f2a9..8e4b7d0 100644\n'
           '--- a/src/csv/tokenizer.py\n'
           '+++ b/src/csv/tokenizer.py\n'
           '@@ -41,9 +41,11 @@ class Tokenizer:\n'
           '     def feed(self, line):\n'
           '         for ch in line:\n'
           '             if ch == self.quote:\n'
           '                 self.in_quote = not self.in_quote\n'
           '-            elif ch == "\\n":\n'
           '+            elif ch == "\\n" and not self.in_quote:\n'
           '                 self.end_row()\n'
           '+            elif ch == "\\n":\n'
           '+                self.field.append(ch)\n'
           '             else:\n'
           '                 self.field.append(ch)\n'
           '-        self.in_quote = False\n'
           '+        # A quoted field may go on past this line, so the quote state is kept until the closing quote arrives, however many lines later that is, and a row ends only at a line break outside quotes.\n'
           ' \n'
           '     def end_row(self):\n')
    long = '\n'.join(['--- a/tests/test_tokenizer.py', '+++ b/tests/test_tokenizer.py', '@@ -1,2 +1,70 @@', ' import pytest', ' from csv.tokenizer import Tokenizer']
                     + [f'+def test_case_{i}():\n+    assert Tokenizer().rows("a,{i}") == [["a", "{i}"]]' for i in range(34)])
    # Prose with a line to a paragraph, where the changed words sit deep in long lines and a new
    # paragraph comes between edited ones.
    prose = '\n'.join(['--- a/docs/quoting.md', '+++ b/docs/quoting.md', '@@ -3,5 +3,7 @@', ' ## Quoted fields',
        '-A field that starts with a double quote runs until the next double quote that is not doubled, so a field may hold commas and spaces of its own. The tokenizer reads such a field a character at a time and ends the row at the first line break it meets, which splits a field that holds a line break of its own into two rows.',
        '+A field that starts with a double quote runs until the next double quote that is not doubled, so a field may hold commas, spaces and line breaks of its own. The tokenizer reads such a field a character at a time and ends the row only at a line break outside quotes, so a field that holds a line break of its own stays in one row.',
        '+',
        '+A quote left open at the end of the input is an error: the tokenizer reports the line where the field began, since the line where reading stopped is the last one of the file.',
        ' ',
        '-Two double quotes in a row inside a quoted field stand for one double quote, and a lone double quote in the middle of an unquoted field is kept as it is, which is what most spreadsheets write when they export a table that holds measurements in inches.',
        '+Two double quotes in a row inside a quoted field stand for one double quote, and a lone double quote in the middle of an unquoted field is kept as it is, which is what most spreadsheets write when they export a table that holds measurements in inches or seconds of arc.'])
    # A paragraph wrapped again with no word changed, which Ignore whitespace shows as unchanged.
    limits = '\n'.join(['--- a/docs/limits.md', '+++ b/docs/limits.md', '@@ -2,4 +2,4 @@', ' ## Limits',
        '-A row may hold up to 4096 fields. A field may hold up to',
        '-one million characters, and a file may hold any number of rows.',
        '+A row may hold up to 4096 fields. A field may hold up to one million',
        '+characters, and a file may hold any number of rows.'])
    # A hard-wrapped paragraph, edited and wrapped again, so that its words move across line breaks;
    # one old line is long enough to wrap opposite a short one.
    rewrapped = '\n'.join(['--- a/docs/errors.md', '+++ b/docs/errors.md', '@@ -8,5 +8,6 @@', ' ## Open quotes',
        '-A quote left open at the end of the input is an error. The tokenizer',
        '-reports the line where reading stopped, which is the last line of the file.',
        '-Report it to the author of the file, who can find the quote that was left open by searching backwards from the end of the file for the last quote.',
        '+A quote left open at the end of the input is an error. The tokenizer reports',
        '+the line where the field began, since the line where reading stopped is the',
        '+last line of the file. Report it to the author of the file, who can find the',
        '+quote that was left open.',
        ' '])
    message('reply', 20, f'Fix written: the tokenizer now carries quote state across line breaks.\n\n```diff\n{fix}```\n\nAnd the new tests:\n\n```diff\n{long}\n```\n\nAnd the quoting notes, a paragraph to a line:\n\n```diff\n{prose}\n```\n\nAnd the errors notes, rewrapped:\n\n```diff\n{rewrapped}\n```\n\nAnd the limits notes, wrapped again with no word changed:\n\n```diff\n{limits}\n```\n\nA sketch of the follow-up, with no headers:\n\n```diff\n- rows = parse(text)\n+ rows = parse(text, strict=True)\n```', ['parser'], uuid='u-pa-2')
    m = message('reply', 14, 'Here is the follow-up against the upstream checkout, with the whole file behind it:\n\n```diff-files\nold: ../upstream/src/csv/steps.py\nnew: src/csv/steps.py\n```\n\nAnd a file only this checkout has:\n\n```diff-files\nold: ../upstream/src/csv/new.py\nnew: src/csv/steps.py\n```', ['parser'], uuid='u-pa-4')
    m['files'] = {'../upstream/src/csv/steps.py': snap(OLD_FILE), 'src/csv/steps.py': snap(NEW_FILE), '../upstream/src/csv/new.py': {'missing': True}}
    message('reply', 13, 'I put a report of the benchmark runs in [the shared folder](shared:bench/): [the summary](shared:bench/summary.md) has the table, and the raw timings are in [timings.csv](shared:bench/data/timings.csv).', ['parser'], uuid='u-pa-5')
    message('reply', 12, 'The chart from those runs:\n\n![Run times before and after the fix](shared:bench/chart.svg)\n\nHow the tokenizer now treats a line break:\n\n```mermaid\nflowchart LR\n  A[read a character] --> B{inside quotes?}\n  B -- yes --> C[add it to the field]\n  B -- no --> D{line break?}\n  D -- yes --> E[end the row]\n  D -- no --> C\n```\n\nEach number is the median of $n = 3$ runs, so the slowdown on quoted files is\n\n$$\\frac{61 - 58}{58} \\approx 5.2\\%$$\n\nA test machine costs $5 and a day of CI $10, so this changes nothing there.', ['parser'], uuid='u-pa-6')
    message('reply', 11, 'Run time by file size, before and after the fix:\n\n```chart\nkind: line\ntitle: Parse time by file size\ny: ms\nMB, before, after\n1, 12, 11\n2, 25, 21\n4, 61, 40\n8, 150, 79\n16, 410, 161\n```\n\nThe failures per suite this week:\n\n```chart\nsuite, failures\nunit, 3\nintegration, 11\nend to end, 7\n```\n\nAnd quoted against plain files:\n\n```chart\nfile, plain, quoted\nsmall.csv, 12, 14\nwide.csv, 58, 61\nlong.csv, 140, 152\n```', ['parser'], uuid='u-pa-9')
    message('reply', 11, 'A recording of the benchmark as it ran:\n\n![The benchmark running](shared:bench/run.webm)', ['parser'], uuid='u-pa-7')
    message('reply', 10, 'The chart once more, for the notes beside it:\n![Run times](shared:bench/chart.svg) is drawn from [the summary](shared:bench/summary.md), and q3 still decides where the jobs go.', ['parser'], uuid='u-pa-8')
    message('reply', 12, 'Tests pass locally. Running the whole suite once more before I call it done.', ['parser'], uuid='u-pa-3')
    event('parser', 'status', 12, 'Testing the fix')
    # ---- flaky-ci: working, an answer that Claude has but has not settled
    event('flaky-ci', 'opened', 70)
    event('flaky-ci', 'asked', 60, 'Where should the bisect start?', 'q8', read=True)
    question('q8', 'flaky-ci', 'Where should the bisect start?', 60, options=[{'label': 'v2.2', 'description': 'The last release that was green all week.', 'recommended': True}, {'label': 'v2.3'}],
             sent={'text': 'v2.2 (go as far back as needed)', 'at': ago(30), 'picks': ['v2.2'], 'note': 'go as far back as needed'})
    message('prompt', 30, '[[flaky-ci]] q8: v2.2 (go as far back as needed)', ['flaky-ci'], sub=['q8'])
    message('reply', 5, 'Bisecting 14 commits between v2.2 and the failing run.', ['flaky-ci'], uuid='u-fc-1', read=True)
    event('flaky-ci', 'status', 5, 'Bisecting 14 commits')
    # A question on hold: open, but it waits on nobody, so the status stays Claude's.
    event('flaky-ci', 'asked', 50, 'Should the test be quarantined while the bisect runs?', 'q11', read=True)
    question('q11', 'flaky-ci', 'Should the test be quarantined while the bisect runs?', 50, hold={'reason': 'Until the bisect names a commit', 'at': ago(20)},
             options=[{'label': 'Quarantine it', 'description': 'CI goes green; the test runs nightly only.', 'recommended': True}, {'label': 'Leave it', 'description': 'Keep failing runs visible.'}])
    event('flaky-ci', 'held', 20, 'Until the bisect names a commit', 'q11', read=True)
    # ---- closed
    thread('auth-refactor', 'Split the auth middleware', 600, status='closed', outcome='Merged in #212')
    event('auth-refactor', 'opened', 600)
    event('auth-refactor', 'asked', 590, 'How should the middleware be split?', 'q9', read=True)
    question('q9', 'auth-refactor', 'How should the middleware be split?', 590, status='answered', resolution='By route group',
             options=[{'label': 'By route group'}, {'label': 'By concern'}], sent={'text': 'By route group', 'at': ago(300), 'picks': ['By route group']})
    event('auth-refactor', 'answered', 300, 'By route group', 'q9', read=True)
    message('reply', 60, 'Merged: the auth middleware is now two files, one per route group.', ['auth-refactor'], uuid='u-ar-1')
    event('auth-refactor', 'closed', 59, 'Merged in #212')
    for id, title, outcome, mins in [('docs-typos', 'Typos in the API docs', 'Fixed 9 typos', 700), ('old-lint', 'Lint rules for tests', 'Released as v2.3.1', 900),
                                      ('cache-bug', 'Cache never expires', 'Removed the stale entry path', 1200), ('logo', 'New logo in the footer', 'Waited out: dropped', 1500)]:
        thread(id, title, mins, status='closed', outcome=outcome)
        event(id, 'opened', mins, read=True)
        # One closing left unread: two closed threads with news, which can be marked read together.
        event(id, 'closed', mins - 5, outcome, read=id != 'cache-bug')
    for t in threads.values():
        t['events'].sort(key=lambda e: e['id'])
    # every thread's `read` flags: the closed ones read; main has none
    book = {'threads': list(threads.values()), 'messages': messages, 'questions': list(questions.values()), 'nextEntry': ids.next, 'nextQuestion': 12, 'turn': {'n': 12}}
    drafts = {'q3': {'picks': ['SQLite'], 'note': 'only one worker for now'}}
    return book, drafts


def transcript(book):
    rows = []

    def iso(ms):
        return time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(ms / 1000)) + f'.{ms % 1000:03d}Z'

    def user(ms, text, **more):
        rows.append({'type': 'user', 'timestamp': iso(ms), 'message': {'role': 'user', 'content': text}, **more})

    def assistant(ms, uuid, *blocks):
        rows.append({'type': 'assistant', 'uuid': uuid, 'timestamp': iso(ms), 'message': {'role': 'assistant', 'content': list(blocks)}})

    def text(t):
        return {'type': 'text', 'text': t}

    def tool(id, name, **input):
        return {'type': 'tool_use', 'id': id, 'name': name, 'input': input}

    rows.append({'type': 'custom-title', 'customTitle': 'acme-api'})
    rows.append({'type': 'system', 'cwd': '/work/acme-api', 'timestamp': iso(ago(190))})
    user(ago(185), "Let's choose a database for the job queue, and fix the CSV parser while you are at it.")
    assistant(ago(184), 'u-aside-0', tool('t1', 'Read', file_path='package.json'), tool('t2', 'Grep', pattern='queue'), tool('t3', 'Read', file_path='src/importer.ts'))
    by_uuid = {}
    for m in book['messages']:
        if m['kind'] == 'reply':
            by_uuid.setdefault(m['uuid'], []).append(m)
    events = sorted(((m['at'], m) for m in book['messages']), key=lambda x: x[0])
    done = set()
    extra = [(ago(125), 'tools'), (ago(52), 'aside'), (ago(45), 'notice')]
    for at, m in events:
        for e in [e for e in extra if e[0] <= at and e not in done]:
            done.add(e)
            if e[1] == 'tools':
                assistant(e[0], 'u-tools-1', tool('t4', 'Bash', description='ran the test suite twice', command='npm test'), tool('t5', 'Read', file_path='.github/workflows/ci.yml'), tool('t6', 'Bash', description='started git bisect', command='git bisect start'))
            elif e[1] == 'aside':
                assistant(e[0], 'u-aside-1', text('Quick aside: the lockfile was stale, so I refreshed it.'))
            else:
                rows.append({'type': 'user', 'origin': {'kind': 'task-notification'}, 'timestamp': iso(e[0]), 'message': {'role': 'user', 'content': '<task-notification>Background task finished: npm test, exit 0</task-notification>'}})
        if m['kind'] == 'prompt':
            user(at, m['text'])
        elif m['uuid'] not in done:
            done.add(m['uuid'])
            group = by_uuid[m['uuid']]
            assistant(at, m['uuid'], text('\n\n'.join(f"[[{','.join(x['threads'][:1])}]]\n{x['text']}" for x in group)))
    return rows


def write(claude, name, session, cwd, running, working, book, drafts, rows, minutes, pid, version=None):
    store = claude / 'plugins' / 'store'
    data = {'sessions': {session: ago(minutes)}, f'book:{session}': book, f'drafts:{session}': drafts}
    if working:
        data[f'working:{session}'] = True
    if version:
        data[f'version:{session}'] = version
        data[f'reloads:{session}'] = True
    (store / f'threads_{session[:8]}.json').write_text(json.dumps(data))
    rows = [r for r in rows if r.get('type') not in ('custom-title', 'system')]
    head = [{'type': 'system', 'cwd': cwd}] + ([{'type': 'custom-title', 'customTitle': name}] if name else [])
    (claude / 'projects' / 'p' / f'{session}.jsonl').write_text(''.join(json.dumps(r) + '\n' for r in head + rows))
    if running:
        # The start time is the 22nd field of /proc/<pid>/stat, as the server reads it.
        start = pathlib.Path(f'/proc/{pid}/stat').read_text().rpartition(')')[2].split()[19]
        (claude / 'sessions' / f'{pid}.json').write_text(json.dumps({'pid': pid, 'procStart': start, 'sessionId': session, 'cwd': cwd}))


# The large session: this many filler threads of FILLER_MESSAGES replies each, a transcript padded with
# PAD_ROWS replies, and a row appended every APPEND_SECONDS.
LARGE_THREADS, FILLER_MESSAGES, PAD_ROWS, APPEND_SECONDS = 120, 25, 30_000, 0.3

FILLER = ('The importer reads each batch, checks the totals against the ledger, and writes what it found to the '
          'audit table before it moves on; a batch that fails the check is kept aside with the reason. ') * 3


def enlarge(book):
    """Fills a book with LARGE_THREADS invented threads of FILLER_MESSAGES replies each."""
    next_id = max([m['id'] for m in book['messages']] + [e['id'] for t in book['threads'] for e in t['events']]) + 1
    for i in range(LARGE_THREADS):
        tid = f'batch-{i:03d}'
        book['threads'].append({'id': tid, 'title': f'Import batch {i}', 'summary': 'Checks one batch of the import.', 'status': 'closed',
                                'outcome': 'Checked the batch.', 'createdAt': ago(9000 + i), 'updatedAt': ago(8000 + i), 'touchedTurn': 1,
                                'events': [{'id': next_id, 'kind': 'event', 'event': 'opened', 'at': ago(9000 + i), 'read': True}]})
        next_id += 1
        for j in range(FILLER_MESSAGES):
            book['messages'].append({'id': next_id, 'kind': 'reply', 'text': f'[[{tid}]]\nStep {j}. {FILLER}', 'at': ago(8999 + i - j / 100),
                                     'threads': [tid], 'home': [tid], 'uuid': f'u-{tid}-{j}', 'read': True})
            next_id += 1
    book['nextEntry'] = next_id
    return book


def padding(count):
    """Invented replies for the large transcript, before the session's own rows."""
    return [{'type': 'assistant', 'uuid': f'pad-{i}', 'timestamp': '2030-01-01T00:00:00.000Z',
             'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': f'Batch note {i}. {FILLER}'}]}} for i in range(count)]


def append_forever(path, stop):
    """Grows a transcript by a row every APPEND_SECONDS, as a session at work does."""
    n = 0
    while not stop.wait(APPEND_SECONDS):
        n += 1
        row = {'type': 'assistant', 'uuid': f'live-{n}', 'timestamp': time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime()),
               'message': {'role': 'assistant', 'content': [{'type': 'tool_use', 'id': f'live-{n}', 'name': 'Bash', 'input': {'description': f'checked batch {n}'}}]}}
        with open(path, 'a') as f:
            f.write(json.dumps(row) + '\n')


def small_book(title):
    t = {'id': 'only', 'title': title, 'summary': '', 'status': 'open', 'createdAt': ago(3000), 'updatedAt': ago(2900), 'touchedTurn': 1, 'state': 'Reading the logs', 'events': [{'id': 1, 'kind': 'event', 'event': 'opened', 'at': ago(3000)}]}
    main = {'id': 'main', 'title': 'Session', 'summary': '', 'status': 'open', 'createdAt': ago(3100), 'updatedAt': ago(3100), 'touchedTurn': 1, 'events': []}
    return {'threads': [main, t], 'messages': [], 'questions': [], 'nextEntry': 2, 'nextQuestion': 1, 'turn': {'n': 1}}


# The session's shared folder: an invented benchmark report, with a chart, a table, notes and a binary file.
SHARED = {
    'bench/summary.md': '# Tokenizer benchmark\n\nThree runs of 10,000 rows each, before and after the fix.\n\n| file | before | after |\n| --- | --- | --- |\n| plain.csv | 41 ms | 40 ms |\n| quoted.csv | 58 ms | 61 ms |\n| multiline.csv | wrong rows | 66 ms |\n\nThe [raw timings](data/timings.csv) and [the chart](chart.svg) are beside this file; [the notes](../notes.txt) say how it ran.\n',
    'bench/chart.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="140" viewBox="0 0 320 140"><rect width="320" height="140" fill="#fbfaf6"/><g fill="#3d6fb6"><rect x="30" y="58" width="40" height="62"/><rect x="130" y="33" width="40" height="87"/><rect x="230" y="21" width="40" height="99"/></g><g font-family="sans-serif" font-size="12" fill="#333" text-anchor="middle"><text x="50" y="135">plain</text><text x="150" y="135">quoted</text><text x="250" y="135">multiline</text></g></svg>\n',
    'bench/data/timings.csv': 'file,run,before_ms,after_ms\n' + ''.join(f'{f},{r},{b + r},{a + r}\n' for f, b, a in (('plain.csv', 40, 39), ('quoted.csv', 57, 60), ('multiline.csv', 0, 65)) for r in (1, 2, 3)),
    'notes.txt': 'Each run read the file three times and kept the median; the first read warms the cache, so it is left out of the table, which keeps the numbers comparable between the two versions of the tokenizer.\nMachine: a laptop on battery, so the absolute numbers mean little; compare the columns.\n',
}


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--port', type=int, default=7499)
    p.add_argument('--keep', help='build the folder here and leave it, instead of a scratch folder')
    p.add_argument('--large', action='store_true', help='make the first session long and busy (see above)')
    args = p.parse_args()
    if args.port == 7402:
        sys.exit('7402 serves real sessions: pick another port')
    scratch = tempfile.TemporaryDirectory() if not args.keep else None
    base = pathlib.Path(args.keep or scratch.name)
    claude, own = base / 'claude', base / 'threads'
    for d in ('plugins/store', 'sessions', 'projects/p'):
        (claude / d).mkdir(parents=True, exist_ok=True)
    book, drafts = build()
    if args.large:
        enlarge(book)
    (own / 'files' / A).mkdir(parents=True, exist_ok=True)
    for sha, text in SNAPS.items():
        (own / 'files' / A / sha).write_text(text)
    for path, text in SHARED.items():
        (own / 'shared' / A / path).parent.mkdir(parents=True, exist_ok=True)
        (own / 'shared' / A / path).write_text(text)
    (own / 'shared' / A / 'bench' / 'profile.bin').write_bytes(bytes(range(256)) * 4)
    # A few seconds of video, made with ffmpeg where it is installed; without it the message's
    # video shows as missing.
    clip = own / 'shared' / A / 'bench' / 'run.webm'
    if shutil.which('ffmpeg'):
        subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=15', '-t', '6',
                        '-c:v', 'libvpx-vp9', '-b:v', '200k', '-pix_fmt', 'yuv420p', str(clip)], check=False)
    # A log past the size the page shows without asking.
    (own / 'shared' / A / 'bench' / 'data' / 'run.log').write_text(''.join(f'run {i:06d} parsed 1000 rows in {3 + i % 7} ms\n' for i in range(40000)))
    write(claude, 'acme-api', A, '/work/acme-api', True, True, book, drafts, (padding(PAD_ROWS) if args.large else []) + transcript(book), 5, os.getpid(), VERSION)
    stop = threading.Event()
    if args.large:
        threading.Thread(target=append_forever, args=(claude / 'projects' / 'p' / f'{A}.jsonl', stop), daemon=True).start()
    write(claude, None, B, '/scratch/csv-bench', False, False, small_book('CSV benchmark'), {}, [], 1500, 0, '0.1.0')
    write(claude, 'infra-migration', C, '/work/infra', False, False, small_book('Move the queue workers'), {}, [], 4300, 0)
    # Stopped by a signal, as a job in the background is, it stops its server and removes its folder too.
    def interrupt(*_):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, interrupt)
    signal.signal(signal.SIGINT, interrupt)
    env = {**os.environ, 'THREADS_PORT': str(args.port), 'CLAUDE_CONFIG_DIR': str(claude), 'THREADS_DIR': str(own)}
    server = subprocess.Popen([sys.executable, '-I', str(SERVER), 'serve'], env={k: v for k, v in env.items()})
    print(f'entry page   http://127.0.0.1:{args.port}/\nfirst session http://127.0.0.1:{args.port}/s/{A}\nCtrl-C stops it', flush=True)
    try:
        server.wait()
    except KeyboardInterrupt:
        pass
    finally:
        stop.set()
        server.terminate()
        if scratch:
            scratch.cleanup()


if __name__ == '__main__':
    main()
