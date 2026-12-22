#!/usr/bin/env python3
"""Serve the web page against invented sessions, to look at it without a real Claude Code session.

  python3 -I threads/tests/live/web-fixture/serve.py [--port 7499] [--keep DIR] [--large] [--live]

It builds a scratch Claude Code folder holding three invented sessions (the first has every kind of thread and
question card; the other two only need to appear on the entry page), runs `threads-server serve` on the port
against it, prints the entry page's URL and the first session's, and stops the server and removes the folder
when interrupted. The times are relative to now, so the ages look right whenever it runs.

--large makes the first session a long, busy one: a book of a few megabytes (LARGE_THREADS threads of
invented filler) and a transcript of tens of megabytes, which grows by a row every APPEND_SECONDS while it
serves, as a working session's does. send_check.mjs, beside this file, times the page against it.

--live gives the db-choice thread LIVE_PAD older replies before its question q3, and every LIVE_SECONDS
while it serves cuts the oldest of them and appends a new reply, as a thread at its history bound loses its
oldest entry with each new one. live_check.mjs, beside this file, types on q3's card against it.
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
# The chart as an earlier message showed it, before the shared file changed: that message keeps this copy.
OLD_CHART = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="140" viewBox="0 0 320 140"><rect width="320" height="140" fill="#fbfaf6"/><g fill="#c8642d"><rect x="30" y="70" width="40" height="50"/><rect x="130" y="60" width="40" height="60"/><rect x="230" y="40" width="40" height="80"/></g></svg>\n'
SNAPS = {hashlib.sha256(t.encode()).hexdigest(): t for t in (OLD_FILE, NEW_FILE, OLD_CHART)}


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


def build(live=False):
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
        m = {'id': ids.take(), 'kind': kind, 'text': text, 'at': ago(minutes), 'threads': held, 'home': held[:1] if home is None else home}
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

    thread('parser', 'CSV parser drops quoted newlines', 120, 'Find why quoted newlines split rows and fix it.', state='Testing the fix')
    thread('flaky-ci', 'Flaky integration test on CI', 70, 'Find the commit that made the test flaky.', state='Bisecting 14 commits')
    # ---- db-choice: a choice on its third version, an unsent pick from the first, a free-text question
    db = thread('db-choice', 'Database for the job queue', 180, 'Pick the store behind the new job queue. Done when one is chosen and the migration plan is written.')
    event('db-choice', 'opened', 180)
    if live:
        for i in range(LIVE_PAD):
            message('reply', 179.5 - i / 1000, f'Earlier note {i}: the queue read its batch and found nothing to retry.', ['db-choice'], uuid=f'u-pad-{i}', read=True)
    message('reply', 178, 'The queue needs at-least-once delivery and has to survive a restart. Three stores fit what the repo already uses.', ['db-choice'], uuid='u-dbc-1', read=True)
    event('db-choice', 'renamed', 174, 'Database for the job queue')
    event('db-choice', 'summary', 174, db['summary'])
    event('db-choice', 'status', 174, 'Comparing options')
    message('reply', 160, 'The importer writes its jobs one row at a time and never deletes them, which matters for whichever queue we pick.', ['db-choice', 'parser'], home=['db-choice'], uuid='u-dbc-2', filed={'db-choice': 40})
    event('db-choice', 'asked', 150, 'Which store should the job queue use?', 'q3', read=True)
    # Sent with no tag, and filed by Claude under the thread it was about.
    message('prompt', 140, 'Whatever we pick has to survive a restart.', ['db-choice'], home=[], filed={'db-choice': 139})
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
    # ---- announce: blocked on a thread, on a question of another thread and on a background task
    announce = thread('announce', 'Announce v2.4', 75, 'Post the release announcement. Done when it is on the blog.')
    announce['blockedBy'] = ['publish', 'q4', 'b5m1', 'b2x9']
    event('announce', 'opened', 75, read=True)
    event('announce', 'status', 74, 'Blocked on [[publish]], q4, "Watch the registry mirror until it has v2.4", "Build the docs"', read=True)
    relayed = message('relayed', 73, 'The release manager says the announcement waits for the registry mirror to catch up, about an hour after publishing.', ['announce'], read=True)
    relayed['source'] = 'another Claude session'
    # ---- mirror: blocked on a background task alone, so it sits under Background work
    mirror = thread('mirror', 'Mirror the docs', 70, 'Copy the v2.4 docs to the mirror. Done when the mirror serves them.')
    mirror['blockedBy'] = ['b5m1']
    event('mirror', 'opened', 70, read=True)
    event('mirror', 'status', 69, 'Running "Watch the registry mirror until it has v2.4"', read=True)['blocked'] = True
    relayed['home'] = []
    relayed['filedAt'] = {'announce': ago(72)}
    # ---- docs-links: blocked on the running monitor, and active: Claude works on it meanwhile, so it
    # sits under Claude working with its status and what it waits on
    links = thread('docs-links', 'Fix the mirror docs links', 65, 'Fix the links the mirror will serve. Done when the link check passes on the mirror.',
                   state='Checking the links.')
    links['blockedBy'] = ['b5m1']
    event('docs-links', 'opened', 65, read=True)
    event('docs-links', 'status', 64, 'Running "Watch the registry mirror until it has v2.4"', read=True)['blocked'] = True
    event('docs-links', 'status', 63, 'Checking the links.', read=True)
    # ---- parser: Claude is working; an unread reply; a retracted question
    event('parser', 'opened', 120)
    message('reply', 110, 'Reproduced: a quoted field with a line break becomes two rows.', ['parser'], uuid='u-pa-1', read=True)
    # A subagent's report filed here: background work's output, folded in the thread to its first line
    report = message('relayed', 108, '## Two edge cases in the CSV parser\n\n'
                     + '\n\n'.join(f'{n}. Case {n}: the tokenizer reads field {n} of a quoted row as two fields when a line break falls inside the quotes, '
                                     'and the reader then shifts every later column of that row by one.' for n in range(1, 25))
                     + '\n\nLast line of the report: run the importer tests after the fix.', ['parser'], read=True)
    report['source'] = 'the subagent "Review the CSV parser for edge cases"'
    report['filedAt'] = {'parser': ago(107)}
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
    message('reply', 13, 'I put a report of the benchmark runs in [the shared folder](shared:bench/): [the summary](shared:bench/summary.md) has the table, and the raw timings are in [timings.csv](shared:bench/data/timings.csv). The runner\'s own log is `bench-logs/run.log:3`, beside the earlier ones in `bench-logs/`; `bench-logs/missing.txt` was never written.', ['parser'], uuid='u-pa-5')
    m = message('reply', 12, 'The chart from those runs:\n\n![Run times before and after the fix](shared:bench/chart.svg)\n\nHow the tokenizer now treats a line break:\n\n```mermaid\nflowchart LR\n  A[read a character] --> B{inside quotes?}\n  B -- yes --> C[add it to the field]\n  B -- no --> D{line break?}\n  D -- yes --> E[end the row]\n  D -- no --> C\n```\n\nEach number is the median of $n = 3$ runs, so the slowdown on quoted files is\n\n$$\\frac{61 - 58}{58} \\approx 5.2\\%$$\n\nA test machine costs $5 and a day of CI $10, so this changes nothing there.', ['parser'], uuid='u-pa-6')
    m['files'] = {'shared:bench/chart.svg': snap(OLD_CHART)}
    message('reply', 11, 'Run time by file size, before and after the fix:\n\n```chart\nkind: line\ntitle: Parse time by file size\ny: ms\nMB, before, after\n1, 12, 11\n2, 25, 21\n4, 61, 40\n8, 150, 79\n16, 410, 161\n```\n\nThe failures per suite this week:\n\n```chart\nsuite, failures\nunit, 3\nintegration, 11\nend to end, 7\n```\n\nAnd quoted against plain files:\n\n```chart\nfile, plain, quoted\nsmall.csv, 12, 14\nwide.csv, 58, 61\nlong.csv, 140, 152\n```', ['parser'], uuid='u-pa-9')
    message('reply', 11, 'To see the slowdown on your machine, run `! python3 bench.py --rows 100000` and compare it with `! python3 bench.py --rows 100000 --quoted`.', ['parser'], uuid='u-pa-10')
    m = message('reply', 11, 'A recording of the benchmark as it ran:\n\n![The benchmark running](shared:bench/run.webm)', ['parser'], uuid='u-pa-7')
    # Not in the folder when it was recorded: the message shows the file as the folder holds it now.
    m['files'] = {'shared:bench/run.webm': {'missing': True}}
    message('reply', 10, 'The chart once more, for the notes beside it:\n![Run times](shared:bench/chart.svg) is drawn from [the summary](shared:bench/summary.md), and q3 still decides where the jobs go.', ['parser'], uuid='u-pa-8')
    message('reply', 12, 'Tests pass locally. Running the whole suite once more before I call it done.', ['parser'], uuid='u-pa-3')
    event('parser', 'status', 12, 'Testing the fix')
    # ---- flaky-ci: working, an answer that Claude has but has not settled
    event('flaky-ci', 'opened', 70)
    # The message the person started the thread with from the page, by its outbox id, which Claude filed here.
    message('prompt', 70, 'The integration test fails about one run in five on CI.', ['flaky-ci'], home=[], filed={'flaky-ci': 70})['newThread'] = 77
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
    # ---- thumbnails: settled checklists whose labels hold a comma and a parenthesised group, one read
    # from its answer's words and one from the picks Claude named when it settled
    thread('thumbnails', 'Thumbnail pipeline', 400, status='closed', outcome='Shipped the new pipeline')
    event('thumbnails', 'opened', 400, read=True)
    steps = [{'label': 'Resize, then crop'}, {'label': 'Dark mode (beta)'}, {'label': 'Sharpen'}, {'label': 'Stabilize'}]
    worded = 'Resize, then crop, Dark mode (beta) [note: try it first], Sharpen (by Friday, if possible)'
    event('thumbnails', 'asked', 390, 'Which steps should the pipeline run?', 'q13', read=True)
    question('q13', 'thumbnails', 'Which steps should the pipeline run?', 390, multiSelect=True, options=steps, status='answered', resolution=worded,
             sent={'text': f'[[thumbnails]] q13: {worded}', 'at': ago(380)})
    event('thumbnails', 'answered', 380, worded, 'q13', read=True)
    event('thumbnails', 'asked', 370, 'Which steps run on old uploads too?', 'q14', read=True)
    question('q14', 'thumbnails', 'Which steps run on old uploads too?', 370, multiSelect=True, options=steps, status='answered',
             resolution='the first two', picks=['Resize, then crop', 'Dark mode (beta)'])
    event('thumbnails', 'answered', 360, 'the first two', 'q14', read=True)
    # q15: answered, reopened when the person reconsidered, and answered again; v1 keeps its own answer.
    sizes = [{'label': '128 px'}, {'label': '256 px'}]
    event('thumbnails', 'asked', 358, 'Which size should a thumbnail be?', 'q15', read=True)
    event('thumbnails', 'answered', 357, '256 px', 'q15', read=True)
    event('thumbnails', 'revised', 355, 'Reopened: added 512 px for high-density screens.', 'q15', read=True)
    question('q15', 'thumbnails', 'Which size should a thumbnail be, now that 512 px is on the table?', 358, options=[*sizes, {'label': '512 px'}],
             status='answered', resolution='512 px', picks=['512 px'], settledAt=ago(353), revision=1, revisedAt=ago(355),
             changed='Reopened: added 512 px for high-density screens.',
             sent={'text': '[[thumbnails]] q15: 512 px', 'at': ago(354), 'picks': ['512 px']},
             versions=[{'text': 'Which size should a thumbnail be?', 'options': sizes, 'at': ago(358),
                        'settled': {'status': 'answered', 'resolution': '256 px', 'picks': ['256 px'],
                                    'sent': {'text': '[[thumbnails]] q15: 256 px', 'at': ago(357), 'picks': ['256 px']}, 'at': ago(357)}}])
    event('thumbnails', 'answered', 353, '512 px', 'q15', read=True)
    event('thumbnails', 'closed', 350, 'Shipped the new pipeline', read=True)
    # ---- log-rotation: a long thread whose history kept only its latest entries, which cut q16's asked
    # event and kept its answer, as the book does past its limit; there is no opened event either.
    thread('log-rotation', 'Log rotation for the worker', 820, status='closed', outcome='Rotated daily, kept 14 days')
    question('q16', 'log-rotation', 'How long should rotated logs be kept?', 820, options=[{'label': '7 days'}, {'label': '14 days'}],
             status='answered', resolution='14 days', picks=['14 days'], settledAt=ago(610))
    event('log-rotation', 'answered', 610, '14 days', 'q16', read=True)
    message('reply', 600, 'Set the worker to rotate its log daily and keep 14 files.', ['log-rotation'], uuid='u-log-1', read=True)
    message('reply', 590, 'The disk alert now has two weeks of headroom.', ['log-rotation'], uuid='u-log-2', read=True)
    event('log-rotation', 'closed', 585, 'Rotated daily, kept 14 days', read=True)
    for id, title, outcome, mins in [('docs-typos', 'Typos in the API docs', 'Fixed 9 typos', 700), ('old-lint', 'Lint rules for tests', 'Released as v2.3.1', 900),
                                      ('cache-bug', 'Cache never expires', 'Removed the stale entry path', 1200), ('logo', 'New logo in the footer', 'Waited out: dropped', 1500)]:
        thread(id, title, mins, status='closed', outcome=outcome)
        event(id, 'opened', mins, read=True)
        # One closing left unread: two closed threads with news, which can be marked read together.
        event(id, 'closed', mins - 5, outcome, read=id != 'cache-bug')
    # A thread that holds only a question waiting on the user. Its entries come after the entries from
    # before them, as a real book's ids follow time.
    thread('dev-server', 'Dev server port', 46, 'Get the dev server back on a port the proxy reaches.')
    event('dev-server', 'opened', 46)
    event('dev-server', 'asked', 45, 'Should I restart the dev server on its old port?', 'q12')
    question('q12', 'dev-server', 'Should I restart the dev server on its old port?', 45)
    # ---- rollout: blocked on another Claude session and on a scheduled job, so it sits under Waits on
    # other sessions
    rollout = thread('rollout', 'Roll out v2.4 to the canary hosts', 40, 'Put v2.4 on the canary hosts. Done when their error rate holds for a day.')
    rollout['blockedBy'] = ['session:infra-oncall', 'c7k2']
    event('rollout', 'opened', 40, read=True)
    event('rollout', 'status', 39, 'Blocked on the session infra-oncall, "Check the canary error rate"', read=True)
    # ---- changelog-page and docs-banner: blocked on what other threads wait on too, so the graph of the
    # threads has nodes with several arrows in. changelog-page waits on announce, which waits on publish:
    # a chain of three; docs-banner waits on publish and q4, as announce does.
    changelog = thread('changelog-page', 'Publish the changelog page', 35, 'Put the v2.4 changelog on the website. Done when the page is live.')
    changelog['blockedBy'] = ['announce']
    event('changelog-page', 'opened', 35, read=True)
    event('changelog-page', 'status', 34, 'Blocked on [[announce]]', read=True)
    banner = thread('docs-banner', 'Update the docs banner for v2.4', 30, 'Point the docs banner at v2.4. Done when the banner names it.')
    banner['blockedBy'] = ['publish', 'q4']
    event('docs-banner', 'opened', 30, read=True)
    event('docs-banner', 'status', 29, 'Blocked on [[publish]], q4', read=True)
    # ---- staging-db: closed a little over two hours ago; it last waited on db-choice, on q3 and on a
    # background task that the book no longer lists
    thread('staging-db', 'Refresh the staging database', 200, status='closed', outcome='Refreshed from the nightly dump')
    event('staging-db', 'opened', 200, read=True)
    event('staging-db', 'status', 190, 'Blocked on [[db-choice]], q3, "Copy the nightly dump to staging"', read=True)
    event('staging-db', 'status', 160, 'Restoring the dump', read=True)
    event('staging-db', 'closed', 140, 'Refreshed from the nightly dump', read=True)
    for t in threads.values():
        t['events'].sort(key=lambda e: e['id'])
    # every thread's `read` flags: the closed ones read
    book = {'threads': list(threads.values()), 'messages': messages, 'questions': list(questions.values()), 'nextEntry': ids.next, 'nextQuestion': 12, 'turn': {'n': 12}}
    # The background work a thread can be blocked on: a monitor still running, a command that ended, and a
    # recurring scheduled job; and, blocking no thread, a subagent that ended, a command still running, and a
    # subagent still running that started a root cause analysis, which the server finds in its transcript,
    # and a subagent that ended, whose analysis the book keeps.
    # Their output files are written where main() builds the folder (task_files).
    now = int(time.time() * 1000)
    book['tasks'] = [{'id': 'b5m1', 'description': 'Watch the registry mirror until it has v2.4', 'kind': 'monitor', 'startedAt': now - 900_000},
                     {'id': 'b2x9', 'description': 'Build the docs', 'kind': 'command', 'ended': 'completed', 'startedAt': now - 2_400_000, 'endedAt': now - 2_280_000},
                     {'id': 'c7k2', 'description': 'Check the canary error rate', 'kind': 'cron', 'startedAt': now - 3_600_000,
                      'scheduled': {'prompt': 'Check the canary error rate and say whether it holds.', 'recurring': True}},
                     {'id': 'a7f3e1', 'description': 'Review the CSV parser for edge cases', 'kind': 'subagent', 'ended': 'completed',
                      'startedAt': now - 1_800_000, 'endedAt': now - 1_500_000},
                     {'id': 'b8q4', 'description': 'Serve the docs on port 8100', 'kind': 'command', 'startedAt': now - 300_000},
                     {'id': 'a9c4d2', 'description': 'Rootcause: export drops the last row', 'kind': 'subagent', 'startedAt': now - 240_000},
                     {'id': 'a2e8b0', 'description': 'Rootcause: import splits quoted commas', 'kind': 'subagent', 'ended': 'completed',
                      'startedAt': now - 7_200_000, 'endedAt': now - 6_600_000, 'analyses': ['rc-20300113-0c9e41']}]
    drafts = {'q3': {'picks': ['SQLite'], 'note': 'only one worker for now'}}
    return book, drafts


# What two compactions left in Claude's context: Claude Code's own summary, and a handoff that a plugin's
# session.compact hook put in its place. Both invented.
SUMMARY_TEXT = (
    'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\n'
    'Summary:\n1. Primary Request and Intent:\n   The user asked to choose a database for the job queue and to fix the CSV parser.\n\n'
    '2. Key Technical Concepts:\n   - At-least-once delivery\n   - Quoted newlines in CSV fields\n'
)
HANDOFF_TEXT = (
    '[handoff] Your context was replaced by a handoff that you wrote, in place of a compaction summary.\n\n'
    '# Handoff 1\n\n## Goal\n\nChoose the store behind the job queue, and fix the CSV parser that drops quoted newlines.\n\n'
    '## Decisions\n\n- D1 (user) The queue must survive a restart.\n- D2 (user) Postgres, since the importer already keeps its jobs there.\n\n'
    '## Next steps\n\n1. Write the migration plan for the `jobs` table.\n2. Run `npm test` again once the parser fix is in.\n'
)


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
    extra = [(ago(150), 'summary'), (ago(125), 'tools'), (ago(100), 'handoff'), (ago(52), 'aside'), (ago(45), 'notice')]
    for at, m in events:
        for e in [e for e in extra if e[0] <= at and e not in done]:
            done.add(e)
            if e[1] == 'tools':
                assistant(e[0], 'u-tools-1', tool('t4', 'Bash', description='ran the test suite twice', command='npm test'), tool('t5', 'Read', file_path='.github/workflows/ci.yml'), tool('t6', 'Bash', description='started git bisect', command='git bisect start'))
            elif e[1] in ('summary', 'handoff'):
                trigger = 'auto' if e[1] == 'summary' else 'manual'
                rows.append({'type': 'system', 'subtype': 'compact_boundary', 'timestamp': iso(e[0]), 'compactMetadata': {'trigger': trigger, 'preTokens': 180000}})
                more = {'isCompactSummary': True, 'isVisibleInTranscriptOnly': True} if e[1] == 'summary' else {}
                user(e[0], SUMMARY_TEXT if e[1] == 'summary' else HANDOFF_TEXT, **more)
            elif e[1] == 'aside':
                assistant(e[0], 'u-aside-1', text('Quick aside: the lockfile was stale, so I refreshed it.'))
            else:
                rows.append({'type': 'user', 'origin': {'kind': 'task-notification'}, 'timestamp': iso(e[0]), 'message': {'role': 'user', 'content': '<task-notification>Background task finished: npm test, exit 0</task-notification>'}})
        if m['kind'] == 'prompt':
            user(at, m['text'])
        elif m['kind'] == 'relayed':
            rows.append({'type': 'user', 'origin': {'kind': 'peer'}, 'timestamp': iso(at), 'message': {'role': 'user', 'content': m['text']}})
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
        # Its hooks let the page run commands, as the plugin's commands setting does.
        data[f'commands:{session}'] = True
        # Its hooks stop its running turn when the page asks.
        data[f'interrupts:{session}'] = True
    (store / f'threads_{session[:8]}.json').write_text(json.dumps(data))
    # The head goes first; a compaction's boundary row stays where it came.
    rows = [r for r in rows if r.get('type') not in ('custom-title', 'system') or r.get('subtype') == 'compact_boundary']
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


# --live: the older replies db-choice starts with, and how often one goes and a new reply comes.
LIVE_PAD, LIVE_SECONDS = 400, 0.7


def update_forever(path, stop):
    """Cuts db-choice's oldest padded reply and appends a new one every LIVE_SECONDS (see --live)."""
    n = 0
    while not stop.wait(LIVE_SECONDS):
        n += 1
        data = json.loads(path.read_text())
        book = data[f'book:{A}']
        padded = [m for m in book['messages'] if m.get('uuid', '').startswith('u-pad-')]
        if padded:
            book['messages'].remove(min(padded, key=lambda m: m['id']))
        at = int(time.time() * 1000)
        book['messages'].append({'id': book['nextEntry'], 'kind': 'reply', 'text': f'Live update {n}: one more batch read.', 'at': at,
                                 'threads': ['db-choice'], 'home': ['db-choice'], 'uuid': f'u-live-{n}', 'read': True})
        book['nextEntry'] += 1
        for t in book['threads']:
            if t['id'] == 'db-choice':
                t['updatedAt'] = at
        tmp = path.with_suffix('.tmp')
        tmp.write_text(json.dumps(data))
        os.replace(tmp, path)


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
    return {'threads': [t], 'messages': [], 'questions': [], 'nextEntry': 2, 'nextQuestion': 1, 'turn': {'n': 1}}


# The session's shared folder: an invented benchmark report, with a chart, a table, notes and a binary file.
SHARED = {
    'bench/summary.md': '# Tokenizer benchmark\n\nThree runs of 10,000 rows each, before and after the fix.\n\n| file | before | after |\n| --- | --- | --- |\n| plain.csv | 41 ms | 40 ms |\n| quoted.csv | 58 ms | 61 ms |\n| multiline.csv | wrong rows | 66 ms |\n\nThe [raw timings](data/timings.csv) and [the chart](chart.svg) are beside this file; [the notes](../notes.txt) say how it ran.\n',
    'bench/chart.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="140" viewBox="0 0 320 140"><rect width="320" height="140" fill="#fbfaf6"/><g fill="#3d6fb6"><rect x="30" y="58" width="40" height="62"/><rect x="130" y="33" width="40" height="87"/><rect x="230" y="21" width="40" height="99"/></g><g font-family="sans-serif" font-size="12" fill="#333" text-anchor="middle"><text x="50" y="135">plain</text><text x="150" y="135">quoted</text><text x="250" y="135">multiline</text></g></svg>\n',
    'bench/data/timings.csv': 'file,run,before_ms,after_ms\n' + ''.join(f'{f},{r},{b + r},{a + r}\n' for f, b, a in (('plain.csv', 40, 39), ('quoted.csv', 57, 60), ('multiline.csv', 0, 65)) for r in (1, 2, 3)),
    'notes.txt': 'Each run read the file three times and kept the median; the first read warms the cache, so it is left out of the table, which keeps the numbers comparable between the two versions of the tokenizer.\nMachine: a laptop on battery, so the absolute numbers mean little; compare the columns.\n',
}


# The output of the fixture's background work: a monitor's long log, whose middle the page leaves out, a
# command's short one, a running command's, and a subagent's transcript beside the session's.
def task_files(base, claude, book):
    folder = base / 'tasks'
    folder.mkdir(parents=True, exist_ok=True)
    logs = {'b5m1': ''.join(f'mirror check {i:04d}: v2.3 still the latest\n' for i in range(600)),
            'b2x9': 'Building the docs...\nWrote 214 pages to site/\n',
            'b8q4': 'Serving site/ at http://127.0.0.1:8100\n'}
    for x in book['tasks']:
        if x['id'] in logs:
            (folder / f"{x['id']}.output").write_text(logs[x['id']])
            x['output'] = str(folder / f"{x['id']}.output")
    sub = claude / 'projects' / 'p' / A / 'subagents'
    sub.mkdir(parents=True, exist_ok=True)
    rows = [{'type': 'user', 'isSidechain': True, 'message': {'role': 'user', 'content': 'Review src/csv/parser.py for edge cases: quoted newlines, empty fields and a BOM.'}},
            {'type': 'assistant', 'isSidechain': True, 'uuid': 'sa1', 'message': {'role': 'assistant', 'content': [
                {'type': 'text', 'text': 'Reading the parser first.'},
                {'type': 'tool_use', 'id': 'st1', 'name': 'Read', 'input': {'file_path': 'src/csv/parser.py'}}]}},
            {'type': 'user', 'isSidechain': True, 'message': {'role': 'user', 'content': [{'type': 'tool_result', 'tool_use_id': 'st1', 'content': '...'}]}},
            {'type': 'assistant', 'isSidechain': True, 'uuid': 'sa2', 'message': {'role': 'assistant', 'content': [
                {'type': 'text', 'text': 'Found two edge cases:\n\n1. A quoted field with a newline is split in two.\n2. A BOM before the header is kept in the first column name.'}]}}]
    (sub / 'agent-a7f3e1.jsonl').write_text(''.join(json.dumps(r) + '\n' for r in rows))
    rows = [{'type': 'user', 'isSidechain': True, 'message': {'role': 'user', 'content': 'Find why the CSV export drops the last row.'}},
            {'type': 'assistant', 'isSidechain': True, 'uuid': 'sb1', 'message': {'role': 'assistant', 'content': [
                {'type': 'tool_use', 'id': 'sr1', 'name': 'Bash', 'input': {'command': "rootcause start <<'EOF'\n{}\nEOF"}}]}},
            {'type': 'user', 'isSidechain': True, 'message': {'role': 'user', 'content': [
                {'type': 'tool_result', 'tool_use_id': 'sr1', 'content': 'Started rc-20300114-5e2d7a. What is the export for?'}]}}]
    (sub / 'agent-a9c4d2.jsonl').write_text(''.join(json.dumps(r) + '\n' for r in rows))


def disk_files(base, own, book):
    """Files outside the shared folder that a reply of the parser thread names: a folder of logs, granted to the
    page as the hooks grant a folder Claude names, with a subfolder it does not open and a name it never shows."""
    logs = pathlib.Path(os.path.realpath(base)) / 'disk' / 'bench-logs'
    (logs / 'old').mkdir(parents=True, exist_ok=True)
    (logs / 'run.log').write_text(''.join(f'run {i}: {1000 + 37 * i} rows/s\n' for i in range(1, 9)))
    (logs / 'old' / 'first.log').write_text('run 1: 900 rows/s\n')
    (logs / '.env').write_text('BENCH_TOKEN=invented\n')
    (own / 'grants').mkdir(parents=True, exist_ok=True)
    (own / 'grants' / f'{A}.json').write_text(json.dumps({'files': [], 'dirs': [str(logs)]}))
    m = next(m for m in book['messages'] if m.get('uuid') == 'u-pa-5')
    m['files'] = {'local:bench-logs/run.log:3': {'local': str(logs / 'run.log'), 'dir': False, 'line': 3},
                  'local:bench-logs/': {'local': str(logs), 'dir': True}}


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--port', type=int, default=7499)
    p.add_argument('--keep', help='build the folder here and leave it, instead of a scratch folder')
    p.add_argument('--large', action='store_true', help='make the first session long and busy (see above)')
    p.add_argument('--live', action='store_true', help='cut and append a reply in db-choice while it serves (see above)')
    p.add_argument('--runnable', action='store_true', help="give the first session a real scratch folder, so that commands sent from the page run there")
    args = p.parse_args()
    if args.port == 7402:
        sys.exit('7402 serves real sessions: pick another port')
    scratch = tempfile.TemporaryDirectory() if not args.keep else None
    base = pathlib.Path(args.keep or scratch.name)
    claude, own = base / 'claude', base / 'threads'
    for d in ('plugins/store', 'sessions', 'projects/p'):
        (claude / d).mkdir(parents=True, exist_ok=True)
    book, drafts = build(args.live)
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
    # Commands the page ran: one that passed, one that failed, and one that has not ended (no runner, so it shows
    # as running until it is stopped, which does nothing here).
    now = int(time.time() * 1000)
    runs = [
        {'id': 1, 'command': 'pytest tests/test_tokenizer.py -q', 'thread': 'parser', 'cwd': '/work/acme-api', 'at': now - 600_000, 'ended': now - 588_000,
         'code': 0, 'size': 0, 'cut': False, 'message': 901},
        {'id': 2, 'command': 'npm run lint', 'thread': None, 'cwd': '/work/acme-api', 'at': now - 300_000, 'ended': now - 296_000,
         'code': 1, 'size': 0, 'cut': False, 'message': 902},
        {'id': 3, 'command': 'python3 bench.py --rows 1000000', 'thread': 'parser', 'cwd': '/work/acme-api', 'at': now - 40_000},
    ]
    logs = {1: '........................................ [100%]\n40 passed in 1.21s\n',
            2: 'src/csv/steps.py:14:1: unused import os\nsrc/csv/steps.py:52:80: line too long (91 > 79)\n2 problems\n',
            3: ''.join(f'run {i:03d}: {1000 + 37 * i} rows/s\n' for i in range(60))}
    for id, text in logs.items():
        (own / 'shared' / A / 'commands').mkdir(parents=True, exist_ok=True)
        (own / 'shared' / A / 'commands' / f'{id}.log').write_text(text)
    (own / 'runs').mkdir(parents=True, exist_ok=True)
    (own / 'runs' / f'{A}.json').write_text(json.dumps({'next': 4, 'runs': [{**r, 'size': len(logs[r['id']])} for r in runs]}))
    cwd = '/work/acme-api'
    if args.runnable:
        cwd = str(base / 'acme-api')
        os.makedirs(cwd, exist_ok=True)
    task_files(base, claude, book)
    disk_files(base, own, book)
    write(claude, 'acme-api', A, cwd, True, True, book, drafts, (padding(PAD_ROWS) if args.large else []) + transcript(book), 5, os.getpid(), VERSION)
    stop = threading.Event()
    if args.large:
        threading.Thread(target=append_forever, args=(claude / 'projects' / 'p' / f'{A}.jsonl', stop), daemon=True).start()
    if args.live:
        threading.Thread(target=update_forever, args=(claude / 'plugins' / 'store' / f'threads_{A[:8]}.json', stop), daemon=True).start()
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
