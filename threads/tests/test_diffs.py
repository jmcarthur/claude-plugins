"""The web page's diffs and word marks, run in node from the page's own code.

index.html holds the diff code between two comment lines, `// ---- diffs begin` and
`// ---- diffs end`; these tests load that section into node, diff invented files, and mark invented
runs of removed and added lines. They are skipped where node is not installed.
"""

import json
import pathlib
import random
import shutil
import subprocess
import unittest

PAGE = pathlib.Path(__file__).resolve().parent.parent / 'web' / 'index.html'
NODE = shutil.which('node')

# Reads the section and the cases from stdin, marks each case, and prints the marks with [ ] around
# removed words and { } around added ones, or null where the run gets no marks. A case with a third
# item, true, is a whole-file line diff instead, printed as [sign and line, old number, new number]. A
# fourth item names the algorithm, histogram by default.
HARNESS = r'''
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  const { code, cases } = JSON.parse(input);
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const { streamMarks, lineDiff, setAlgo } = new Function(
    "esc", code + "\nreturn { streamMarks, lineDiff, setAlgo: (a) => (DIFF_ALGO = a) };")(esc);
  const show = (h) =>
    h.replace(/<del>/g, "[").replace(/<\/del>/g, "]").replace(/<ins>/g, "{").replace(/<\/ins>/g, "}")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const sign = { ctx: " ", del: "-", add: "+" };
  const out = cases.map(([dels, adds, whole, algo]) => {
    setAlgo(algo ?? "histogram");
    if (whole) return lineDiff(dels, adds).map((o) => [sign[o.k] + o.text, o.o ?? null, o.n ?? null]);
    const m = streamMarks(dels, adds);
    return m && [m[0].map(show), m[1].map(show)];
  });
  process.stdout.write(JSON.stringify(out));
});
'''


def section():
    text = PAGE.read_text()
    start = text.index('// ---- diffs begin')
    end = text.index('// ---- diffs end')
    return text[text.index('\n', start) + 1:end]


def marks(*cases):
    run = subprocess.run(
        [NODE, '-e', HARNESS],
        input=json.dumps({'code': section(), 'cases': cases}),
        capture_output=True, text=True, check=True, timeout=60)
    return json.loads(run.stdout)


@unittest.skipIf(NODE is None, 'node is not installed')
class StreamMarks(unittest.TestCase):
    def test_rewrapped_paragraph_marks_only_the_changed_word(self):
        [(old, new)] = marks((
            ['The parser reads each field in turn and keeps the quote',
             'state across line breaks, so a quoted newline stays in its field.'],
            ['The parser reads each field in turn and',
             'keeps the quote state across line breaks, so a quoted',
             'newline stays inside its field.'],
        ))
        self.assertEqual(old, [
            'The parser reads each field in turn and keeps the quote',
            'state across line breaks, so a quoted newline stays [in] its field.',
        ])
        self.assertEqual(new, [
            'The parser reads each field in turn and',
            'keeps the quote state across line breaks, so a quoted',
            'newline stays {inside} its field.',
        ])

    def test_split_line_marks_only_the_added_word(self):
        [(old, new)] = marks((
            ['alpha beta gamma delta epsilon zeta'],
            ['alpha beta gamma', 'delta epsilon zeta eta'],
        ))
        self.assertEqual(old, ['alpha beta gamma delta epsilon zeta'])
        self.assertEqual(new, ['alpha beta gamma', 'delta epsilon zeta {eta}'])

    def test_line_inserted_among_edited_lines_marks_only_the_edits(self):
        [(old, new)] = marks((
            ['  const rows = parse(text);',
             '  const total = rows.length;',
             '  return render(rows, total);'],
            ['  const rows = parse(text, { strict: true });',
             '  if (!rows.length) return empty();',
             '  const total = rows.length + 1;',
             '  return render(rows, total, opts);'],
        ))
        self.assertEqual(old, [
            '  const rows = parse(text);',
            '  const total = rows.length;',
            '  return render(rows, total);',
        ])
        self.assertEqual(new[1], '{  if (!rows.length) return empty();}')
        # The old line's `);` matches the inserted line's as well as this one's, and the diff takes
        # the inserted line's: the mark here runs on over the `);`.
        self.assertTrue(new[0].startswith('  const rows = parse(text{, { strict: true }'))
        self.assertIn('{+ 1}', new[2])
        self.assertIn('{, opts}', new[3])

    def test_unrelated_replacement_gets_no_marks(self):
        self.assertEqual(marks((
            ['Install with pip and run the server.'],
            ['The cache expires after ten minutes unless pinned.'],
        )), [None])

    def test_a_common_word_inside_an_insertion_does_not_split_it(self):
        [(old, new)] = marks((
            ['Send the report to whoever is on call this week.'],
            ['Send the report to whoever is on call, or to the team lead if nobody is, this week.'],
        ))
        self.assertEqual(old, ['Send the report to whoever is on call this week.'])
        self.assertEqual(
            new, ['Send the report to whoever is on call{, or to the team lead if nobody is,} this week.'])

    def test_a_match_of_words_wins_over_a_match_of_the_spaces_around_them(self):
        [(old, new)] = marks((
            ['reports the line where reading stopped, which is the last line'],
            ['reports the line where the field began, since the line where reading stopped is the last line'],
        ))
        self.assertEqual(old, ['reports the line where reading stopped[, which] is the last line'])
        self.assertEqual(new, [
            'reports the line where {the field began, since the line where} reading stopped is the last line'])

    def test_marks_never_cover_text_both_sides_share_in_order(self):
        old_lines = ['One two three four five six seven eight nine ten.']
        new_lines = ['One two three four FIVE six seven eight nine ten.']
        [(old, new)] = marks((old_lines, new_lines))
        self.assertEqual(old, ['One two three four [five] six seven eight nine ten.'])
        self.assertEqual(new, ['One two three four {FIVE} six seven eight nine ten.'])



def line_diff(a, b, algo='histogram'):
    [ops] = marks((a, b, True, algo))
    return [tuple(op) for op in ops]


@unittest.skipIf(NODE is None, 'node is not installed')
class LineDiff(unittest.TestCase):
    def test_a_function_moved_past_a_new_one_keeps_the_unchanged_one_whole(self):
        old = ['int add(int a, int b)', '{', '    return a + b;', '}', '',
               'int sub(int a, int b)', '{', '    return a - b;', '}']
        new = ['int sub(int a, int b)', '{', '    return a - b;', '}', '',
               'int mul(int a, int b)', '{', '    return a * b;', '}', '',
               'int add(int a, int b)', '{', '    return a + b;', '}']
        # The rarest lines anchor the match, so sub stays whole rather than pairing its braces and
        # blank line with add's; patience anchors on the lines found once, alike here, and Myers,
        # which finds the fewest edits, pairs them.
        signs = {algo: [line for line, _, _ in line_diff(old, new, algo)] for algo in ('histogram', 'patience', 'myers')}
        self.assertEqual(signs['patience'], signs['histogram'])
        self.assertEqual(signs['myers'][:2], ['-int add(int a, int b)', '+int sub(int a, int b)'])
        self.assertEqual(signs['histogram'], [
            '-int add(int a, int b)', '-{', '-    return a + b;', '-}', '-',
            ' int sub(int a, int b)', ' {', '     return a - b;',
            '+}', '+', '+int mul(int a, int b)', '+{', '+    return a * b;',
            '+}', '+', '+int add(int a, int b)', '+{', '+    return a + b;', ' }',
        ])

    def test_every_line_keeps_its_place_and_numbers(self):
        # Random files from a few lines, most of them repeated, and random edits of them.
        rng = random.Random(7)
        pool = ['}', '}', '', '', '{', 'return x;', 'a', 'b', 'c', 'd']
        cases = []
        for _ in range(300):
            old = [rng.choice(pool) for _ in range(rng.randrange(1, 16))]
            new = [line for line in old if rng.random() > 0.3]
            for _ in range(rng.randrange(4)):
                new.insert(rng.randrange(len(new) + 1), rng.choice(pool))
            cases.extend((old, new, True, algo) for algo in ('histogram', 'patience', 'myers'))
        for (old, new, _, _), ops in zip(cases, marks(*cases)):
            self.assertEqual([l[1:] for l, o, _ in ops if o is not None], old)
            self.assertEqual([l[1:] for l, _, n in ops if n is not None], new)
            self.assertEqual([o for _, o, _ in ops if o is not None], list(range(1, len(old) + 1)))
            self.assertEqual([n for _, _, n in ops if n is not None], list(range(1, len(new) + 1)))

if __name__ == '__main__':
    unittest.main()
