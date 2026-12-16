// Answers in words and the options each names, for labelsIn in hooks/model.ts and its copy in
// web/index.html: hooks/model.test.ts and tests/test_answers.py run both on these cases.
export default [
  {
    why: "labels with a comma and with a parenthesised group",
    labels: [
      "Clean audio",
      "Dark mode (beta)",
      "Resize, then crop",
      "Sharpen",
      "Stabilize",
    ],
    text: "Clean audio, Dark mode (beta), Resize, then crop, Sharpen",
    picks: ["Clean audio", "Dark mode (beta)", "Resize, then crop", "Sharpen"],
  },
  {
    why: "words that only start with a label",
    labels: ["Yes", "No"],
    text: "Nobody asked for that",
    picks: [],
  },
  {
    why: "an option's note, with a comma and another label in it",
    labels: ["Clean audio", "Sharpen", "Stabilize"],
    text: "Clean audio [note: crop more, Stabilize later], Sharpen",
    picks: ["Clean audio", "Sharpen"],
  },
  {
    why: "the options not checked that have a note",
    labels: ["Clean audio", "Sharpen", "Stabilize"],
    text: "Clean audio; not checked: Stabilize [note: later]",
    picks: ["Clean audio"],
  },
  {
    why: "two picks and a tail",
    labels: ["Clean audio", "Sharpen", "Stabilize"],
    text: "Clean audio, Stabilize; not checked: Sharpen [note: too slow]",
    picks: ["Clean audio", "Stabilize"],
  },
  {
    why: "the note on the question, with a comma",
    labels: ["Clean audio", "Sharpen", "Stabilize"],
    text: "Clean audio, Sharpen (by Friday, if possible)",
    picks: ["Clean audio", "Sharpen"],
  },
  {
    why: "a label with a parenthesised group, then a note",
    labels: ["Dark mode (beta)", "Light mode"],
    text: "Dark mode (beta) (for now)",
    picks: ["Dark mode (beta)"],
  },
  {
    why: "a label that starts another one",
    labels: ["Resize", "Resize, then crop"],
    text: "Resize, then crop",
    picks: ["Resize, then crop"],
  },
  {
    why: "both a label and a longer one that starts with it",
    labels: ["Resize", "Resize, then crop"],
    text: "Resize, Resize, then crop",
    picks: ["Resize", "Resize, then crop"],
  },
  {
    why: "case is ignored",
    labels: ["JSON", "SQLite"],
    text: "sqlite",
    picks: ["SQLite"],
  },
  {
    why: "labels joined by words other than commas name none",
    labels: ["JSON", "SQLite"],
    text: "JSON and SQLite",
    picks: [],
  },
  {
    why: "words of the user's before a label",
    labels: ["JSON", "SQLite"],
    text: "whatever is simplest, SQLite",
    picks: ["SQLite"],
  },
  {
    why: "a checklist sent with nothing checked",
    labels: ["JSON", "SQLite"],
    text: "none checked",
    picks: [],
  },
  {
    why: "a choice, with a note on the option not picked",
    labels: ["Postgres", "Redis"],
    text: "Postgres; not picked: Redis [note: no new services]",
    picks: ["Postgres"],
  },
  {
    why: "a note that never closes",
    labels: ["JSON", "SQLite"],
    text: "JSON (for now, SQLite",
    picks: ["JSON"],
  },
];
