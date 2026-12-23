// The browser tour: one invented session, played in order, cut into short videos. Both sides are
// scripted here. A step with `claude` applies Claude's work to the book, as the hooks apply its replies
// and tool calls; any other step is the person's, done in the page. `hold` is how long, in
// milliseconds, the state a step reaches shows in the GIF; a step with none shows no frame of its own.
// A step of `desktop` or `phone` steps runs only in that layout.
//
// The person's steps: goto (a path), click or hover (a Playwright selector), type (text, into a
// selector or the focused field), key (a key name), back (the browser's Back), select (a <select>
// and its value), scroll (a selector, brought to the view's start, center or end), caption (a line
// of text over the state as it is, with `at`, a selector to point an arrow at). "{session}" in a path or selector stands for
// the session's id. README.md beside this file says more.
// Claude's: says (the person's message, typed elsewhere), reply (text with tag lines), thread, ask,
// settle, file (the arguments of the model's tools), working (whether a turn runs), wait (story time that
// passes, such as "3m"), read: "all" (the person has read everything so far), share (files put in
// the session's shared folder: path to text), started (a background task: id and description), ended
// (a background task's id and how it ended).

const REQUEST =
  "Three things: importing my bank's CSV double-counts transfers between my own accounts; I'd like the monthly report as an HTML page; and test_rollover fails on CI about once a week.";

const session = {
  id: "3f2a9c1e-7b4d-4c8e-9a61-2f4b8d0e7c15",
  name: "pocket-ledger",
  cwd: "/work/pocket-ledger",
  // What happened before the tour: a release, done and read; then a request that Claude split into
  // three threads, read; then a question about budgets and news on two threads, not yet read.
  before: [
    { says: "Tag the 0.4 release and add its changelog entry." },
    { wait: "20s" },
    {
      thread: {
        id: "release",
        title: "Release 0.4",
        summary: "Tag v0.4.0 and write its changelog entry.",
        status: "Tagging v0.4.0.",
      },
    },
    {
      reply:
        "[[release]]\nTagged v0.4.0 and added its changelog entry: CSV import for three banks, and the new `ledger budget` command.",
    },
    { wait: "5s" },
    { thread: { id: "release", close: "Tagged v0.4.0." } },
    { read: "all" },
    { wait: "5m" },
    { says: REQUEST },
    { wait: "40s" },
    {
      thread: {
        id: "import-dupes",
        title: "Transfers imported twice",
        summary:
          "A transfer between the user's own accounts shows up in both banks' exports, and the importer books it twice. Done when each transfer is booked once.",
        status: "Reproducing the double count.",
      },
    },
    {
      thread: {
        id: "html-report",
        title: "Monthly report as HTML",
        summary:
          "Render `ledger report` as one HTML page per month. Done when the user is happy with a real month's page.",
        status: "Choosing how to render.",
      },
    },
    {
      thread: {
        id: "flaky-ci",
        title: "test_rollover fails on CI",
        summary:
          "test_rollover fails about once a week on CI and never locally. Done when the cause is fixed, not retried.",
        status: "Rerunning it under other timezones.",
      },
    },
    {
      ask: {
        thread: "html-report",
        question: "How should the report be rendered?",
        context:
          "The report is a table of categories per month, a chart of spending by week, and the budget's remaining balance. It's one page, made by `ledger report --html`, and nothing serves it.",
        options: [
          {
            label: "Jinja2",
            description:
              "A template file, with loops and filters. One new dependency, the one most Python projects already know.",
            preview:
              "```html\n<table>\n{% for c in categories %}\n  <tr><td>{{ c.name }}</td><td>{{ c.spent | money }}</td></tr>\n{% endfor %}\n</table>\n```",
            recommended: true,
          },
          {
            label: "string.Template",
            description:
              "The standard library's templates: no dependency, but no loops, so the rows are built in Python.",
            preview:
              '```python\nrows = "".join(ROW.substitute(name=c.name, spent=money(c.spent)) for c in categories)\npage = PAGE.substitute(rows=rows)\n```',
          },
          {
            label: "f-strings",
            description:
              "HTML built in Python code. Quickest to start, hardest to change the look of later.",
            preview:
              '```python\nrows = "".join(f"<tr><td>{c.name}</td><td>{money(c.spent)}</td></tr>" for c in categories)\n```',
          },
        ],
      },
    },
    {
      reply:
        "[[import-dupes]]\nA transfer between two of your accounts appears in both banks' exports, once going out and once coming in, and the importer books both. I'm reproducing it with two of the sample exports.\n\n[[html-report]]\nOne HTML page per month works well for this. Before I build it, one choice for you: q1.\n\n[[flaky-ci]]\n`test_rollover` works out which month a budget rolls over in from today's date. I'm rerunning it under timezones ahead of and behind UTC to catch the failure.",
    },
    { read: "all" },
    { wait: "12m" },
    {
      says: "Also, set monthly budgets for my main categories from the last three months.",
    },
    { wait: "1m" },
    {
      thread: {
        id: "budgets",
        title: "Monthly budgets",
        summary:
          "Set a monthly budget for each main category from the last three months' spending. Done when every budget is set.",
        status: "Working out the averages.",
      },
    },
    {
      ask: {
        thread: "budgets",
        question: "What should groceries get each month?",
        context:
          "Groceries came to 380, 455 and 410 over the last three months. The other five categories barely moved, so I've used their averages.",
      },
    },
    {
      reply:
        "[[budgets]]\nFive of the six are easy: their averages. Groceries jumps around, so that one's your call: q2.",
    },
    { wait: "9m" },
    { thread: { id: "import-dupes", status: "Finding where it's booked." } },
    {
      reply:
        "[[import-dupes]]\nReproduced it: with both sample exports, each of the four transfers is booked twice. Looking for where.",
    },
    { wait: "6m" },
    {
      reply:
        "[[flaky-ci]]\nStill passing in UTC-12 through UTC+12. Trying the zones further out next.",
    },
  ],
};

// Another project's session, so that the entry page lists more than one.
const others = [
  {
    id: "9e8d7c6b-5a4f-4f0b-8c6e-1d7a2b9e4f30",
    name: "garden-planner",
    cwd: "/work/garden-planner",
    ago: "26h",
    before: [
      { says: "Add frost dates to the planting calendar." },
      {
        thread: {
          id: "frost-dates",
          title: "Frost dates in the calendar",
          summary: "Show the last spring frost and first autumn frost.",
          status: "Fetching dates by postcode.",
        },
      },
      {
        reply:
          "[[frost-dates]]\nThe calendar now shades the weeks between the last spring frost and the first autumn frost.",
      },
      { thread: { id: "frost-dates", close: "Shipped in the calendar." } },
      { read: "all" },
    ],
  },
];

// The importer before and after the fix, for the diff-files block: as released, and as it stands.
const IMPORTER_OLD = `"""Reads bank exports into the ledger."""

import csv

from .model import Entry


def read_export(path, account):
    """Yields an Entry for each row of a bank's CSV export, with the amount as a
    number and the payee trimmed."""
    with open(path, newline="") as f:
        for row in csv.DictReader(f):
            yield Entry(
                date=row["Date"],
                amount=parse_amount(row["Amount"]),
                payee=row["Description"].strip(),
                account=account,
            )


def import_all(exports, ledger):
    """Adds every row of every export to the ledger."""
    for path, account in exports:
        for entry in read_export(path, account):
            ledger.add(entry)


def parse_amount(text):
    return round(float(text.replace(",", "")), 2)
`;
const IMPORTER_NEW = `"""Reads bank exports into the ledger."""

import csv

from .model import Entry, Transfer, days_between


def read_export(path, account):
    """Yields an Entry for each row of a bank's CSV export, with the amount as a number
    in the account's currency and the payee trimmed."""
    with open(path, newline="") as f:
        for row in csv.DictReader(f):
            yield Entry(
                date=row["Date"],
                amount=parse_amount(row["Amount"]),
                payee=row["Description"].strip(),
                account=account,
            )


def pair_transfers(entries):
    """An amount leaving one of the user's accounts and the same amount arriving in another
    within three days is one Transfer; every other entry passes through as it is."""
    pending = {}
    for e in sorted(entries, key=lambda e: e.date):
        match = next((p for p in pending.get(abs(e.amount), []) if p.account != e.account and days_between(p, e) <= 3 and p.amount == -e.amount), None)
        if match is None:
            pending.setdefault(abs(e.amount), []).append(e)
            continue
        pending[abs(e.amount)].remove(match)
        yield Transfer(source=match if match.amount < 0 else e, target=e if match.amount < 0 else match)
    for left in pending.values():
        yield from left


def import_all(exports, ledger):
    """Adds every row of every export to the ledger, booking a transfer between two
    of your own accounts once rather than once from each side."""
    entries = []
    for path, account in exports:
        entries.extend(read_export(path, account))
    for entry in pair_transfers(entries):
        ledger.add(entry)


def parse_amount(text):
    return round(float(text.replace(",", "").replace("$", "")), 2)
`;

const FIX = `diff --git a/ledger/importer.py b/ledger/importer.py
index 9e14ad5..fb172f2 100644
--- a/ledger/importer.py
+++ b/ledger/importer.py
@@ -2,7 +2,7 @@
 
 import csv
 
-from .model import Entry
+from .model import Entry, Transfer, days_between
 
 
 def read_export(path, account):
@@ -18,11 +18,29 @@ def read_export(path, account):
             )
 
 
+def pair_transfers(entries):
+    """An amount leaving one of the user's accounts and the same amount arriving in another
+    within three days is one Transfer; every other entry passes through as it is."""
+    pending = {}
+    for e in sorted(entries, key=lambda e: e.date):
+        match = next((p for p in pending.get(abs(e.amount), []) if p.account != e.account and days_between(p, e) <= 3 and p.amount == -e.amount), None)
+        if match is None:
+            pending.setdefault(abs(e.amount), []).append(e)
+            continue
+        pending[abs(e.amount)].remove(match)
+        yield Transfer(source=match if match.amount < 0 else e, target=e if match.amount < 0 else match)
+    for left in pending.values():
+        yield from left
+
+
 def import_all(exports, ledger):
-    """Adds every row of every export to the ledger."""
+    """Adds every row of every export to the ledger, booking a transfer between two
+    of your own accounts once rather than once from each side."""
+    entries = []
     for path, account in exports:
-        for entry in read_export(path, account):
-            ledger.add(entry)
+        entries.extend(read_export(path, account))
+    for entry in pair_transfers(entries):
+        ledger.add(entry)
 
 
 def parse_amount(text):
`;

// A thread's row in the inbox, and its title: the row holds links of its own, to the questions that
// wait and to the threads it is blocked on, so a press goes on the title.
const R = (id) => `[data-k="row-${id}"]`;
const T = (id) => `${R(id)} .rtitle`;
const ASK = (id, q) => `${R(id)} a[href="#/t/${id}/${q}"]`;
// A thread's box in the graph of the threads.
const G = (id) =>
  `.dagpop .dag-graph g.node[aria-label="Open the thread ${id}"]`;
// The background task that the importer's fix waits on in the fourth video.
const REIMPORT = "b5k8m2q7";

// What Claude shares in the last videos: the yearly summary so far, as Markdown, a chart, its data,
// and a first draft of the page. The chart follows the page's light or dark theme.
const SUMMARY = {
  "2026-summary/summary.md": `# 2026 so far

Spending by month, from the imported statements. Transfers between your own accounts are left out. What a month leaves of its budget carries into the next.

| Month | Spent | Budget | Left |
| --- | ---: | ---: | ---: |
| January | 2,140 | 2,400 | 260 |
| February | 1,980 | 2,400 | 680 |
| March, to the 12th | 870 | 2,400 | 2,210 |

Groceries went up 9% from January to February; everything else held steady.

- [The chart](spending.svg)
- [The monthly totals](months.csv)
- [Spending by category](categories.csv)
- [A first draft of the page](yearly.html)
`,
  "2026-summary/months.csv": `month,spent,budget
2026-01,2140,2400
2026-02,1980,2400
2026-03,870,2400
`,
  "2026-summary/categories.csv": `month,groceries,rent,transport,eating out,other
2026-01,410,1100,180,240,210
2026-02,447,1100,160,95,178
2026-03,151,0,72,88,559
`,
  "2026-summary/spending.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="450" viewBox="0 0 480 300" font-family="sans-serif">
  <style>
    .bg { fill: #fbfaf6 } .ink { fill: #22201c } .soft { fill: #55514a } .axis { stroke: #b9b4a8 }
    @media (prefers-color-scheme: dark) {
      .bg { fill: #24221e } .ink { fill: #ece8df } .soft { fill: #b3ada1 } .axis { stroke: #5c574e }
    }
  </style>
  <rect class="bg" width="480" height="300"/>
  <text class="ink" x="24" y="34" font-size="18" font-weight="700">Spent each month</text>
  <line class="axis" x1="60" y1="250" x2="456" y2="250"/>
  <line x1="60" y1="70" x2="456" y2="70" stroke="#d0533f" stroke-dasharray="6 4"/>
  <text x="456" y="62" font-size="12" text-anchor="end" fill="#d0533f">budget 2,400</text>
  <rect x="90" y="89" width="80" height="161" fill="#4a7fb8"/>
  <rect x="210" y="101" width="80" height="149" fill="#4a7fb8"/>
  <rect x="330" y="185" width="80" height="65" fill="#9db7d4"/>
  <text class="ink" x="130" y="80" font-size="13" text-anchor="middle">2,140</text>
  <text class="ink" x="250" y="92" font-size="13" text-anchor="middle">1,980</text>
  <text class="ink" x="370" y="176" font-size="13" text-anchor="middle">870</text>
  <text class="soft" x="130" y="272" font-size="13" text-anchor="middle">Jan</text>
  <text class="soft" x="250" y="272" font-size="13" text-anchor="middle">Feb</text>
  <text class="soft" x="370" y="272" font-size="13" text-anchor="middle">Mar so far</text>
</svg>
`,
  "2026-summary/yearly.html": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>2026 so far</title>
  <link rel="stylesheet" href="report.css">
</head>
<body>
  <h1>2026 so far</h1>
  <img src="spending.svg" alt="Spent each month">
  <table>
    <thead>
      <tr><th>Month</th><th>Spent</th><th>Budget</th><th>Left</th></tr>
    </thead>
    <tbody>
      <tr><td>January</td><td>2,140</td><td>2,400</td><td>260</td></tr>
      <tr><td>February</td><td>1,980</td><td>2,400</td><td>680</td></tr>
      <tr><td>March, to the 12th</td><td>870</td><td>2,400</td><td>2,210</td></tr>
    </tbody>
  </table>
  <script src="sort-table.js"></script>
</body>
</html>
`,
};

const steps = [
  // ---------------------------------------------------------------- 1. Coming back to a session
  { video: "1-coming-back", title: "Coming back to a session" },
  { goto: "/", hold: 800 },
  {
    caption: "Here's every Claude Code session on your computer",
    at: '.srow:has(a[href="/s/{session}"])',
  },
  { click: 'a[href="/s/{session}"]', hold: 1200 },
  {
    desktop: [
      {
        caption:
          "Threads sorts the session's work by whether it's waiting on you or on Claude",
        at: ".list",
      },
    ],
    phone: [
      {
        caption:
          "Threads sorts the session's work by whether it's waiting on you or on Claude",
        at: R("budgets"),
      },
    ],
  },
  {
    caption: "It marks what you haven't read yet",
    at: ".row.unread .dot >> nth=0",
  },
  {
    // A desktop opens the session on the thread that waits.
    desktop: [
      {
        caption: "Claude needs a decision. Type your answer right on the card",
        at: "#note-q2",
      },
      { type: "Make it 450 a month.", into: "#note-q2", hold: 600 },
      { click: '[data-act="send"]', hold: 1400 },
    ],
    phone: [
      {
        caption:
          "Claude needs a decision. Press its question to go right to it",
        at: ASK("budgets", "q2"),
      },
      { click: ASK("budgets", "q2"), hold: 1200 },
      { caption: "Type your answer", at: "#note-q2-p" },
      { type: "Make it 450 a month.", into: "#note-q2-p", hold: 600 },
      { click: '[data-act="sendq"][data-q="q2"]', hold: 1400 },
    ],
  },
  {
    claude: [
      { wait: "20s" },
      { settle: { question: "q2", answer: "Groceries: 450 a month." } },
      { thread: { id: "budgets", status: "Setting the six budgets." } },
      {
        reply:
          "[[budgets]]\nGroceries gets 450 a month. Setting all six budgets with `ledger budget set` now.",
      },
    ],
    hold: 1600,
  },
  {
    desktop: [
      {
        caption:
          "Claude takes it from there, and Threads moves it out of your way",
        at: R("budgets"),
      },
      { click: T("import-dupes"), hold: 1200 },
      {
        caption: "Then you catch up on what you missed",
        at: ".unreadline >> nth=0",
      },
    ],
    phone: [
      // Back from the question to its thread, then to the inbox.
      { click: "a.back", hold: 1600 },
      { click: "a.back", hold: 1200 },
      {
        caption:
          "Claude takes it from there, and Threads moves it out of your way",
        at: R("budgets"),
      },
      { click: T("import-dupes"), hold: 1200 },
      { caption: "Then you catch up on what you missed" },
      { click: "a.back", hold: 1200 },
    ],
  },

  // ---------------------------------------------------------------- 2. Answering a question
  { video: "2-answer", title: "Answering a question" },
  {
    desktop: [
      // Open the thread that waits.
      { click: T("html-report"), hold: 1200 },
      {
        scroll: '[data-act="pick"][data-q="q1"][data-i="1"]',
        block: "end",
        hold: 600,
      },
      {
        caption:
          "Claude has a question for you, with a few answers to pick from",
        at: "#card-q1",
      },
      { click: '[data-act="pick"][data-q="q1"][data-i="1"]', hold: 1600 },
      { click: '[data-act="pick"][data-q="q1"][data-i="0"]', hold: 1400 },
      {
        caption: "Add a note to the option it's about",
        at: '[data-act="onote"][data-q="q1"][data-i="0"]',
      },
      { click: '[data-act="onote"][data-q="q1"][data-i="0"]', hold: 500 },
      {
        type: "Keep it to one template file, please.",
        into: '[data-bind="onote:q1:0"]',
        hold: 600,
      },
      {
        caption: "Pick one. Claude won't see it until you hit Send",
        at: '[data-act="send"]',
      },
      { click: '[data-act="send"]', hold: 1600 },
    ],
    phone: [
      { hold: 1200 },
      { click: T("html-report"), hold: 1500 },
      { click: "#card-q1", hold: 900 },
      {
        caption:
          "Claude has a question for you, with a few answers to pick from",
        at: '[data-act="pick"][data-q="q1"][data-i="0"]',
      },
      { click: '[data-act="pick"][data-q="q1"][data-i="1"]', hold: 1600 },
      { click: '[data-act="pick"][data-q="q1"][data-i="0"]', hold: 1400 },
      {
        caption: "Add a note to the option it's about",
        at: '[data-act="onote"][data-q="q1"][data-i="0"]',
      },
      { click: '[data-act="onote"][data-q="q1"][data-i="0"]', hold: 500 },
      {
        type: "Keep it to one template file, please.",
        into: '[data-bind="onote:q1:0"]',
        hold: 600,
      },
      {
        caption: "Pick one. Claude won't see it until you hit Send",
        at: '[data-act="sendq"][data-q="q1"]',
      },
      { click: '[data-act="sendq"][data-q="q1"]', hold: 1600 },
    ],
  },
  {
    claude: [
      { wait: "30s" },
      { settle: { question: "q1", answer: "Jinja2, in one template file." } },
      {
        thread: { id: "html-report", status: "Building the report template." },
      },
      {
        reply:
          "[[html-report]]\nJinja2 it is, in one file: `ledger/templates/report.html.j2`. Building it now.",
      },
    ],
    hold: 1200,
  },
  { caption: "Claude takes your answer and gets back to work" },

  // ---------------------------------------------------------------- 3. Reading a fix
  { video: "3-diffs", title: "Reading a fix" },
  {
    claude: [
      { wait: "2m" },
      { thread: { id: "import-dupes", status: "Testing the fix." } },
      {
        reply: `[[import-dupes]]\nFound it: \`import_all\` adds each export's rows as they come, so a transfer arrives once from each side. The fix pairs a payment out of one of your accounts with the same amount coming into another within three days, and books the pair once:\n\n\`\`\`diff\n${FIX}\`\`\`\n\nThe importer as it stands, against the 0.4 release:\n\n\`\`\`diff-files\nold: ../pocket-ledger-0.4/ledger/importer.py\nnew: ledger/importer.py\n\`\`\``,
      },
    ],
    hold: 1800,
  },
  {
    desktop: [{ click: T("import-dupes"), hold: 1500 }],
    phone: [
      { click: "a.back", hold: 900 },
      { click: "a.back", hold: 1200 },
      { click: T("import-dupes"), hold: 1500 },
    ],
  },
  { scroll: ".diff", block: "start", hold: 900 },
  { caption: "Claude shows you its code changes as diffs", at: ".diff" },
  { caption: "Pop it out if you want more room", at: '[data-act="diffpop"]' },
  { click: '[data-act="diffpop"]', hold: 1800 },
  {
    caption: "Turn on wrapping to read long lines",
    at: '.dpop [data-act="diffwrap"]',
  },
  { click: '.dpop [data-act="diffwrap"]', hold: 2000 },
  {
    caption: "Or put the two sides next to each other",
    at: '.dpop [data-act="diffview"][data-v="side"]',
  },
  { click: '.dpop [data-act="diffview"][data-v="side"]', hold: 2400 },
  { click: '.dpop [data-act="diffpopclose"]', hold: 900 },
  { scroll: '.diff:has([data-v="expand"])', block: "start", hold: 700 },
  {
    caption: "Here Claude compares two files on disk",
    at: '.diff:has([data-v="expand"])',
  },
  {
    click: '.diff:has([data-v="expand"]) [data-act="diffpop"]',
    hold: 1500,
  },
  {
    caption: "So you can open up the whole file",
    at: '.dpop [data-act="diffview"][data-v="expand"]',
  },
  { click: '.dpop [data-act="diffview"][data-v="expand"]', hold: 2400 },
  { click: '.dpop [data-act="diffpopclose"]', hold: 900 },
  {
    claude: [
      { wait: "1m" },
      {
        reply:
          "[[import-dupes]]\nThe pairing's tests pass here. To run them yourself: `! python3 -m unittest tests.test_importer`",
      },
    ],
  },
  { scroll: '[data-act="cmdask"]', block: "center", hold: 1200 },
  {
    caption: "Claude can hand you a command to run. Press it",
    at: '[data-act="cmdask"]',
  },
  { click: '[data-act="cmdask"]', hold: 900 },
  {
    caption: "You see what runs, and where, before it does",
    at: ".askpop",
  },
  { click: "#cmdrun", hold: 300 },
  { until: '[data-mid]:has-text("I ran a command")', hold: 1400 },
  {
    caption: "Its output goes to Claude, in your name",
    at: '[data-mid]:has-text("I ran a command")',
  },
  {
    claude: [
      { wait: "15s" },
      {
        thread: { id: "import-dupes", status: "Re-importing March to check." },
      },
      {
        reply:
          "[[import-dupes]]\nSame as here: all four pass. Next I'll import March again and check the totals.",
      },
      // Read as it arrives, so the unread count does not float over the reply.
      { read: "all" },
    ],
  },
  {
    scroll: '[data-mid]:has-text("all four pass")',
    block: "end",
    hold: 2200,
  },

  // ---------------------------------------------------------------- 4. Keeping up
  { video: "4-keeping-up", title: "Keeping up" },
  {
    claude: [
      { wait: "3m" },
      {
        reply:
          '[[flaky-ci]]\nCaught it: in a timezone ahead of UTC, the test\'s "today" is already tomorrow on the last day of a month, so the budget rolls over a month early. CI runs in UTC+13 on some of its machines.',
      },
      { thread: { id: "flaky-ci", status: "Pinning the test's clock." } },
      {
        started: {
          id: REIMPORT,
          description: "Re-import March and compare the totals",
        },
      },
      { thread: { id: "import-dupes", blocked_by: [REIMPORT] } },
      {
        reply:
          "[[import-dupes]]\nThe importer's tests pass on CI too. The one red run today was [[flaky-ci]]'s, not this change's. March is importing again in the background, so I can compare its totals.",
      },
      { thread: { id: "budgets", blocked_by: ["import-dupes"] } },
      {
        reply:
          '[[budgets]]\nFive of the six are set. "Other" comes to 640 a month because its three months hold transfers that were booked twice, so I\'ll set it once [[import-dupes]] is fixed.',
      },
    ],
    hold: 2000,
  },
  {
    desktop: [
      {
        scroll: '[data-act="chip"][data-kind="t"][data-id="flaky-ci"]',
        block: "center",
        hold: 900,
      },
      {
        caption: "When Claude mentions another thread, you can follow the link",
        at: '[data-act="chip"][data-kind="t"][data-id="flaky-ci"] >> nth=-1',
      },
      {
        hover: '[data-act="chip"][data-kind="t"][data-id="flaky-ci"] >> nth=-1',
        hold: 1200,
      },
      { caption: "Hover over it for a quick look", at: ".peek .box" },
    ],
    phone: [
      {
        scroll: '[data-act="chip"][data-kind="t"][data-id="flaky-ci"]',
        block: "center",
        hold: 900,
      },
      {
        caption: "When Claude mentions another thread, you can follow the link",
        at: '[data-act="chip"][data-kind="t"][data-id="flaky-ci"] >> nth=-1',
      },
      {
        click: '[data-act="chip"][data-kind="t"][data-id="flaky-ci"] >> nth=-1',
        hold: 1200,
      },
      { caption: "Tap it for a quick look", at: ".sheet .panel" },
    ],
  },
  { click: '[data-act="peekopen"]', hold: 2600 },
  {
    desktop: [{ click: T("html-report"), hold: 1200 }],
    phone: [{ click: "a.back", hold: 1200 }],
  },
  {
    caption: "To start a thread of your own, press New thread",
    at: '[data-act="newthread"] >> visible=true',
  },
  { click: '[data-act="newthread"] >> visible=true', hold: 800 },
  { type: "Once both fixes are in, tag 0.5.", into: "#newtext", hold: 600 },
  { click: '[data-act="newsend"]', hold: 1200 },
  {
    desktop: [
      {
        caption: "It waits in the list until Claude opens and names it",
        at: '[data-k^="newrow-"] >> visible=true',
      },
    ],
    phone: [
      {
        caption: "It waits here until Claude opens and names it",
        at: ".phead >> visible=true",
      },
    ],
  },
  {
    claude: [
      { wait: "30s" },
      {
        thread: {
          id: "release-05",
          title: "Release 0.5",
          summary:
            "Tag v0.5.0 with the transfer and timezone fixes. Done when it is tagged.",
          blocked_by: ["flaky-ci", "import-dupes"],
        },
      },
      { file: { threads: ["release-05"], prompts: true } },
      {
        reply:
          "[[release-05]]\nI'll tag 0.5 as soon as [[flaky-ci]] and [[import-dupes]] are fixed.",
      },
    ],
    hold: 1200,
  },
  {
    caption: "A thread that waits on other work says what it waits on",
    at: ".tstatus >> visible=true",
  },
  { phone: [{ click: "a.back", hold: 900 }] },
  {
    caption: "Graph draws every thread and what it waits on",
    at: '[data-act="dag"] >> visible=true',
  },
  { click: '[data-act="dag"] >> visible=true', hold: 400 },
  { until: ".dagpop .dag-graph svg", hold: 2400 },
  {
    desktop: [
      { hover: G("import-dupes"), hold: 1200 },
      {
        caption: "Point at a thread to pick out its arrows",
        at: G("import-dupes"),
      },
      { hover: G("budgets"), hold: 1200 },
      { caption: "Press a thread to open it", at: G("budgets") },
      { click: G("budgets"), hold: 300 },
      { hover: '[data-mid]:has-text("comes to 640")', hold: 2400 },
      { click: T("release-05"), hold: 1200 },
    ],
    phone: [
      // A phone shows the graph at a size it can read, wider than the window: the background task
      // that import-dupes waits on is off to the side.
      {
        scroll: `.dagpop .dag-graph g.node[data-key*="${REIMPORT}"]`,
        block: "nearest",
        inline: "end",
        hold: 1600,
      },
      { click: G("import-dupes"), hold: 1200 },
      {
        caption: "Tap a thread to pick out its arrows",
        at: G("import-dupes"),
      },
      { scroll: G("budgets"), block: "nearest", inline: "start" },
      { click: G("budgets"), hold: 1200 },
      { caption: "Tap it again to open it", at: G("budgets") },
      { click: G("budgets"), hold: 600 },
      {
        scroll: '[data-mid]:has-text("comes to 640")',
        block: "end",
        hold: 2400,
      },
      { click: "a.back", hold: 900 },
      { click: T("release-05"), hold: 1200 },
    ],
  },
  {
    claude: [
      { wait: "4m" },
      {
        reply:
          "[[flaky-ci]]\nThe test now pins its clock to the last day of a month in UTC+13 and in UTC-11, so it fails the same way everywhere, and the rollover code takes the budget's own timezone.",
      },
      {
        thread: {
          id: "flaky-ci",
          close: "Fixed: the test relied on the local timezone.",
        },
      },
    ],
    hold: 1200,
  },
  {
    caption:
      "flaky-ci (test_rollover fails on CI) is closed, so Release 0.5 now waits on import-dupes alone",
    at: ".tstatus >> visible=true",
  },
  {
    claude: [
      { wait: "1m" },
      { ended: { id: REIMPORT, how: "completed" } },
      {
        reply:
          "[[import-dupes]]\nMerged: a transfer between your accounts is booked once, as a Transfer, and the March import no longer counts 14 of them twice.",
      },
      {
        thread: {
          id: "import-dupes",
          close: "Fixed: each transfer is booked once.",
        },
      },
      { wait: "30s" },
      {
        reply:
          '[[budgets]]\nWith each transfer booked once, "other" comes to 320 a month. All six budgets are set.',
      },
      { thread: { id: "budgets", close: "Set all six budgets." } },
      { thread: { id: "release-05", status: "Tagging v0.5.0." } },
      {
        reply: "[[release-05]]\nBoth fixes are in. Tagging v0.5.0 now.",
      },
    ],
    hold: 1200,
  },
  {
    caption:
      "When both are closed, threads tells Claude, and Claude takes it up again",
    at: ".tstatus >> visible=true",
  },
  {
    desktop: [{ click: T("html-report") }],
    phone: [{ click: "a.back", hold: 1200 }],
  },
  {
    caption:
      "Claude closes finished threads with how they turned out. You can mark them all read in one go",
    at: '[data-act="markread"][data-g="closed"]',
  },
  { click: '[data-act="markread"][data-g="closed"]', hold: 1500 },
  {
    desktop: [
      { type: "report", into: "#find", hold: 600 },
      { caption: "Type to find a thread", at: "#find" },
    ],
    phone: [
      { type: "report", into: "#find-p", hold: 600 },
      { caption: "Type to find a thread", at: "#find-p" },
    ],
  },
  { key: "Control+A" },
  { key: "Backspace", hold: 1200 },

  // ---------------------------------------------------------------- 5. Talking it through
  { video: "5-talking", title: "Talking it through" },
  {
    phone: [
      {
        caption: "Light mode, dark mode, or whatever your phone uses",
        at: '[data-act="theme"]',
      },
      { click: '[data-act="theme"][data-v="light"]' },
      { click: '[data-act="theme"][data-v="dark"]', hold: 1500 },
      { click: T("html-report"), hold: 1000 },
    ],
  },
  {
    claude: [
      { wait: "6m" },
      {
        reply:
          "[[html-report]]\nThe March report is ready at `out/2026-03.html`: the category table, the weekly chart and the remaining balance, from one template. A few things only you can check: q3.",
      },
      {
        ask: {
          thread: "html-report",
          question: "Could you look over the sample report?",
          context:
            "Open `out/2026-03.html` in your browser. Check off what you've done.",
          kind: "checklist",
          options: [
            {
              label: "Open it",
              description: "Check the table and the chart read right.",
            },
            {
              label: "Dark mode",
              description:
                "Switch your system to dark mode and look at the chart again.",
            },
            {
              label: "Print preview",
              description: "Check that it fits on two pages when printed.",
            },
          ],
        },
      },
    ],
  },
  {
    desktop: [
      { scroll: "#card-q3", block: "start", hold: 1200 },
      {
        caption: "Not sure what to pick? Ask Claude about it right on the card",
        at: '[data-bind="chat:q3"]',
      },
      {
        type: "Whose numbers are in the sample?",
        into: '[data-bind="chat:q3"]',
        hold: 500,
      },
      { click: '[data-act="chat"][data-q="q3"]', hold: 1400 },
    ],
    phone: [
      { click: "#card-q3", hold: 1500 },
      { click: '[data-act="tab"][data-v="d"]', hold: 800 },
      {
        caption: "Not sure what to pick? Ask Claude about it right on the card",
        at: "#chat-q3-p",
      },
      {
        type: "Whose numbers are in the sample?",
        into: "#chat-q3-p",
        hold: 500,
      },
      { click: '[data-act="chat"][data-q="q3"]', hold: 1400 },
    ],
  },
  {
    claude: [
      { wait: "20s" },
      {
        reply:
          "[[html-report]] [[q3]]\nNone of yours: it's built from `tests/fixtures/march.csv`, a made-up month. I've said so in the question.",
      },
      {
        ask: {
          thread: "html-report",
          revise: "q3",
          changed: "Says where the sample's numbers come from.",
          question: "Could you look over the sample report?",
          context:
            "Open `out/2026-03.html` in your browser. Its numbers are made up, from `tests/fixtures/march.csv`. Check off what you've done.",
          kind: "checklist",
          options: [
            {
              label: "Open it",
              description: "Check the table and the chart read right.",
            },
            {
              label: "Dark mode",
              description:
                "Switch your system to dark mode and look at the chart again.",
            },
            {
              label: "Print preview",
              description: "Check that it fits on two pages when printed.",
            },
          ],
        },
      },
    ],
    hold: 2200,
  },
  {
    phone: [{ click: '[data-act="tab"][data-v="q"]', hold: 1200 }],
  },
  {
    caption:
      "Claude reworded the question. You can still flip back to the old version",
    at: '[data-act="ver"][data-q="q3"]',
  },
  { select: '[data-act="ver"][data-q="q3"]', value: "1", hold: 1800 },
  { click: '[data-act="backv"][data-q="q3"]', hold: 1000 },
  { click: '[data-act="pick"][data-q="q3"][data-i="0"]', hold: 600 },
  { click: '[data-act="pick"][data-q="q3"][data-i="1"]', hold: 600 },
  { caption: "Claude can also ask for a checklist. Tick off what you've done" },
  {
    desktop: [{ click: '[data-act="send"]', hold: 1500 }],
    phone: [{ click: '[data-act="sendq"][data-q="q3"]', hold: 1500 }],
  },
  {
    claude: [
      { wait: "30s" },
      {
        settle: { question: "q3", answer: "Opened it and checked dark mode." },
      },
      {
        ask: {
          thread: "html-report",
          question: "One check left: does it print on two pages?",
          kind: "checklist",
          options: [
            {
              label: "Print preview",
              description: "Check that it fits on two pages when printed.",
            },
          ],
        },
      },
      { reply: "[[html-report]]\nThanks. One check left: q4." },
    ],
  },
  {
    desktop: [{ scroll: "#card-q4", block: "center", hold: 1800 }],
    phone: [
      { click: "a.back", hold: 900 },
      { scroll: "#card-q4", block: "center", hold: 1800 },
    ],
  },
  { caption: "Or just reply in the thread", at: "#compose" },
  {
    type: "Print preview cuts the chart in half. Can you fix that first?",
    into: "#compose",
    hold: 500,
  },
  { click: '[data-act="send"]', hold: 1400 },
  {
    claude: [
      { wait: "20s" },
      {
        settle: {
          question: "q4",
          hold: "Until the chart stays whole when printed",
        },
      },
      {
        thread: {
          id: "html-report",
          status: "Keeping the chart whole in print.",
        },
      },
      {
        reply:
          "[[html-report]]\nOn it: the chart will move to the next page rather than split. I'll ask q4 again once it does.",
      },
      { working: false },
    ],
    hold: 1200,
  },
  {
    caption: "Claude holds it while it fixes that, so it stops waiting on you",
    at: "#card-q4",
  },

  // ---------------------------------------------------------------- 6. Sharing files
  { video: "6-sharing", title: "Sharing files" },
  {
    claude: [
      { wait: "9m" },
      { working: true },
      { share: SUMMARY },
      {
        reply:
          "[[html-report]]\nThe yearly page has a first cut. Its chart so far:\n\n![Spent each month](shared:2026-summary/spending.svg)\n\nThe numbers behind it and a draft of the page are in [the shared folder](shared:2026-summary/).",
      },
      {
        thread: {
          id: "html-report",
          status: "Laying out the yearly page.",
        },
      },
      { working: false },
      // Read as it arrives, so the unread count does not float over the reply.
      { read: "all" },
    ],
  },
  { scroll: "[data-mid]:has(img.inimg)", block: "start", hold: 1400 },
  { caption: "Claude can put pictures right in its replies", at: "img.inimg" },
  { click: "img.inimg", hold: 1800 },
  {
    caption: "They're files Claude saved for you",
    at: '.shpop .crumbs [data-path="2026-summary"]',
  },
  { click: '.shpop .crumbs [data-path="2026-summary"]', hold: 1200 },
  {
    caption: "You can look through the rest of them here",
    at: '.shpop .shlist [data-path="2026-summary/summary.md"]',
  },
  {
    click: '.shpop .shlist [data-path="2026-summary/summary.md"]',
    hold: 2600,
  },
  { click: '.shpop .crumbs [data-path="2026-summary"]', hold: 700 },
  {
    click: '.shpop .shlist [data-path="2026-summary/yearly.html"]',
    hold: 1200,
  },
  {
    caption:
      "Threads shows web pages as source code and never runs anything in here",
  },
  { click: '.shpop button[data-act="sharedclose"]', hold: 1000 },
  {
    caption: "You can send Claude files too",
    at: '.compose [data-act="attach"]',
  },
  { attach: "card-app.png", via: '.compose [data-act="attach"]', hold: 1000 },
  {
    type: "My card app says 910 for March so far, not 870. What's the other 40?",
    into: "#compose",
    hold: 500,
  },
  { click: '.compose [data-act="send"]', hold: 1200 },
  {
    claude: [
      { wait: "30s" },
      {
        reply:
          "[[html-report]]\nThe $40 is your transfer to savings on March 9. The card app counts it as spending; the ledger books it as a transfer between your own accounts, so it isn't in the 870. `pair_transfers` in `ledger/importer.py:21` does that.",
      },
      { working: false },
      { read: "all" },
    ],
  },
  {
    scroll: '[data-mid]:has(img[src*="card-app"])',
    block: "start",
    hold: 1200,
  },
  {
    caption: "Pictures show right in your message",
    at: 'img[src*="card-app"]',
  },
  {
    scroll: '[data-mid]:has-text("transfer to savings on March 9")',
    block: "end",
    hold: 2400,
  },
  {
    caption: "Press a file Claude names to open it right at that line",
    at: 'a.shlink:has(code:text-is("ledger/importer.py:21"))',
  },
  {
    click: 'a.shlink:has(code:text-is("ledger/importer.py:21"))',
    hold: 3000,
  },
  { click: '.shpop button[data-act="sharedclose"]', hold: 1000 },

  // ---------------------------------------------------------------- 7. Diagrams, charts and math
  { video: "7-diagrams", title: "Diagrams, charts and math" },
  { scroll: "#compose", block: "end", hold: 600 },
  {
    type: "How does what's left carry over?",
    into: "#compose",
    hold: 500,
  },
  { click: '[data-act="send"]', hold: 1200 },
  {
    claude: [
      { wait: "40s" },
      {
        reply:
          "[[html-report]]\nEach month starts from its budget plus whatever the month before left:\n\n```mermaid\nflowchart LR\n  A[Budget + leftover] --> B{Spent less?}\n  B -- yes --> C[Rest carries over]\n  B -- no --> D[Next month gets less]\n```\n\nSo what's left after month $m$ is\n\n$$L_m = B + L_{m-1} - S_m$$\n\nwhere $B$ is the budget and $S_m$ what you spent. For February that's $2400 + 260 - 1980 = 680$.",
      },
      { working: false },
      { read: "all" },
    ],
    hold: 1400,
  },
  { scroll: ".mmd >> nth=-1", block: "center", hold: 600 },
  { caption: "Claude can draw diagrams too", at: ".mmdsvg >> nth=-1" },
  {
    caption: "Hit Source to see what it wrote",
    at: '[data-act="mmdsrc"] >> nth=-1',
  },
  { click: '[data-act="mmdsrc"] >> nth=-1', hold: 2200 },
  { click: '[data-act="mmdsrc"] >> nth=-1', hold: 900 },
  { caption: "Open it up to see it bigger", at: ".mmdsvg >> nth=-1" },
  { click: ".mmdsvg >> nth=-1", hold: 2400 },
  {
    desktop: [{ click: '.mmdpop button[data-act="diffpopclose"]', hold: 800 }],
    phone: [
      { caption: "If it's wide, scroll sideways" },
      { scroll: ".mmdpop .node >> nth=-1", inline: "end", hold: 1600 },
      { caption: "Press Back when you're done" },
      { back: true, hold: 800 },
    ],
  },
  { scroll: ".math-block >> nth=-1", block: "center", hold: 600 },
  { caption: "And it can write out math", at: ".math-block >> nth=-1" },
  { scroll: "#compose", block: "end", hold: 600 },
  {
    type: "How did last year go, month by month?",
    into: "#compose",
    hold: 500,
  },
  { click: '[data-act="send"]', hold: 1200 },
  {
    claude: [
      { wait: "30s" },
      {
        reply:
          "[[html-report]]\nUnder budget in every month but two:\n\n```chart\ntitle: Spent against budget, 2025\ny: dollars\nmonth, budget, spent\n2025-01, 2400, 2310\n2025-02, 2400, 2050\n2025-03, 2400, 2280\n2025-04, 2400, 2190\n2025-05, 2400, 2620\n2025-06, 2400, 2240\n2025-07, 2400, 2150\n2025-08, 2400, 2710\n2025-09, 2400, 2120\n2025-10, 2400, 2060\n2025-11, 2400, 2230\n2025-12, 2400, 2380\n```\n\nMay and August went over, by $220 and $310.",
      },
      { working: false },
      { read: "all" },
    ],
    hold: 1400,
  },
  { scroll: ".chart >> nth=-1", block: "center", hold: 600 },
  { caption: "Claude can draw charts", at: ".chartsvg >> nth=-1" },
  {
    desktop: [{ hover: ".chartsvg svg >> nth=-1", hold: 2400 }],
    phone: [
      { caption: "Tap one to read its values" },
      { click: ".chartsvg svg >> nth=-1", hold: 2400 },
    ],
  },
  {
    caption: "Hit Data to see the numbers",
    at: '[data-act="chartdata"] >> nth=-1',
  },
  { click: '[data-act="chartdata"] >> nth=-1', hold: 2600 },
];

// The rest of the project, so that its tests run when the page runs them.
const MODEL = `"""What the ledger holds."""

from dataclasses import dataclass
from datetime import date


@dataclass(frozen=True)
class Entry:
    date: str
    amount: float
    payee: str
    account: str


@dataclass(frozen=True)
class Transfer:
    source: Entry
    target: Entry


def days_between(a, b):
    return abs((date.fromisoformat(b.date) - date.fromisoformat(a.date)).days)
`;
const IMPORTER_TESTS = `import unittest

from ledger.importer import pair_transfers
from ledger.model import Entry, Transfer


def entry(day, amount, account, payee="Transfer"):
    return Entry(date=f"2026-03-{day:02}", amount=amount, payee=payee, account=account)


class PairTransfers(unittest.TestCase):
    def test_a_transfer_is_booked_once(self):
        out, into = entry(2, -500.0, "checking"), entry(3, 500.0, "savings")
        self.assertEqual(list(pair_transfers([out, into])), [Transfer(source=out, target=into)])

    def test_the_sides_may_arrive_three_days_apart(self):
        out, into = entry(2, -500.0, "checking"), entry(5, 500.0, "savings")
        self.assertEqual(list(pair_transfers([into, out])), [Transfer(source=out, target=into)])

    def test_sides_further_apart_stay_two_entries(self):
        out, into = entry(2, -500.0, "checking"), entry(9, 500.0, "savings")
        self.assertEqual(len(list(pair_transfers([out, into]))), 2)

    def test_a_refund_to_the_same_account_is_no_transfer(self):
        paid = entry(2, -40.0, "checking", "Hardware store")
        refund = entry(4, 40.0, "checking", "Hardware store")
        self.assertEqual(len(list(pair_transfers([paid, refund]))), 2)
`;

export const script = {
  // Each layout's server listens on its own port, from this one up.
  port: 7480,
  start: "2026-03-12T14:05:00-04:00",
  timezone: "America/New_York",
  session,
  others,
  // The project's files, relative to its folder, for the diff-files block and the tests the page runs.
  files: {
    "ledger/__init__.py": "",
    "ledger/model.py": MODEL,
    "ledger/importer.py": IMPORTER_NEW,
    "tests/__init__.py": "",
    "tests/test_importer.py": IMPORTER_TESTS,
    "../pocket-ledger-0.4/ledger/importer.py": IMPORTER_OLD,
  },
  steps,
};
