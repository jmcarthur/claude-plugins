"""The web page's reader of answers in words, run in node from the page's own code.

index.html holds labelsIn between two comment lines, `// ---- answers begin` and `// ---- answers end`;
this test loads that section into node and runs it on the cases in answer-cases.mjs, which
hooks/model.test.ts runs on labelsIn in hooks/model.ts, so that the two copies read answers alike. It
is skipped where node is not installed.
"""

import json
import pathlib
import shutil
import subprocess
import unittest

HERE = pathlib.Path(__file__).resolve().parent
PAGE = HERE.parent / 'web' / 'index.html'
CASES = HERE / 'answer-cases.mjs'
NODE = shutil.which('node')

# Reads the section and the cases' path from stdin, and prints each case's why, the options the
# page's labelsIn reads from its text, and the options the case expects.
HARNESS = r'''
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", async () => {
  const { code, cases } = JSON.parse(input);
  const labelsIn = new Function(code + "\nreturn labelsIn;")();
  const { default: all } = await import(cases);
  const out = all.map((c) => [c.why, labelsIn(c.text, c.labels), c.picks]);
  process.stdout.write(JSON.stringify(out));
});
'''


def section():
    text = PAGE.read_text()
    start = text.index('// ---- answers begin')
    end = text.index('// ---- answers end')
    return text[text.index('\n', start) + 1:end]


@unittest.skipIf(NODE is None, 'node is not installed')
class LabelsIn(unittest.TestCase):
    def test_the_page_reads_each_case_as_the_hooks_do(self):
        run = subprocess.run(
            [NODE, '-e', HARNESS],
            input=json.dumps({'code': section(), 'cases': CASES.as_uri()}),
            capture_output=True, text=True, check=True, timeout=60)
        results = json.loads(run.stdout)
        self.assertGreater(len(results), 10)
        for why, got, want in results:
            with self.subTest(why):
                self.assertEqual(got, want)


if __name__ == '__main__':
    unittest.main()
