# The browser tour

The GIFs of the web UI in the threads README come from here. One invented
session, played from a script, is cut into short videos, each rendered twice: at
a desktop window's size and at a phone's.

- `script.mjs` holds the session: the person's steps and Claude's, in order,
  with how long each state shows. Change a line there to change that moment of
  the tour.
- `run.mjs` plays the script. Claude's steps go through the plugin's own model
  code (`hooks/model.ts`), the same functions the hooks call, into a scratch
  store that the real `threads-server` serves. The person's steps drive the page
  in Chromium under Playwright. What the page sends (messages, answers, read
  marks, drafts) is applied the way the hooks apply it. Nothing calls a model.
  The page's clock is Playwright's, so the times it shows are the script's.
  After each step the runner waits until the page shows the new state and takes
  one screenshot.
- `assemble.py` turns each video's screenshots into a GIF: each state shows for
  its hold, the pointer glides between the places it clicks, and typing appears
  a few characters at a time.

A run of both layouts takes about two minutes, less than the GIFs last.

## Running it

It needs Node 23.6 or later (it runs `model.ts` directly), Python 3 with Pillow,
Linux (the runner registers its own process as the running session), and
Playwright with a Chromium. Install Playwright anywhere, for example in a
scratch folder:

```
npm install --prefix /tmp/tour-deps playwright
npx --prefix /tmp/tour-deps playwright install chromium
```

Then, from this folder:

```
NODE_PATH=/tmp/tour-deps/node_modules node run.mjs
python3 -I assemble.py
```

`run.mjs` writes each state to `out/<layout>/<video>/` with a `timeline.json`,
and `assemble.py` writes `out/<video>-<layout>.gif`. The threads README shows
copies kept in the repository's top-level `media/threads-tour/`, outside the
plugin so that installs do not carry them; copy the GIFs there to update it.
Options:

- `--layout desktop` or `--layout phone` renders one layout.
- `--video 3` records only that video; the ones before it still play, for the
  state it starts from. Give it more than once for several.
- `--out DIR` writes somewhere other than `out/`.
- `--keep` leaves the scratch folder (the store, the transcript, the server's
  folder) and prints where it is.
- `TOUR_BROWSER` picks the browser: a Playwright channel such as `chrome`, or
  the path of a Chromium executable. Unset, Playwright's own Chromium runs.

The servers listen on ports 7480 (desktop) and 7481 (phone), set in
`script.mjs`.

## Writing steps

Each step in `script.mjs` is one of these; `hold` is how long, in milliseconds,
the state it reaches shows, and a step without one shows no frame of its own.

- `{ video, title }` starts a video. Steps before the first one set the scene
  and are not recorded.
- `{ goto: "/" }` opens a page of the server.
- `{ click }`, `{ hover }`: a Playwright selector. The runner scrolls the panes
  holding it into view first, as a person would, and stops when something else
  lies over the element's center, where it presses.
- `{ type, into }` types the text into the field, or into the focused one.
- `{ key }` presses a key, such as `"n"` or `"Control+A"`.
- `{ back: true }` presses the browser's Back.
- `{ select, value }` picks an option of a `<select>`.
- `{ attach, via }` presses the button `via` and picks the file `attach` (a path
  relative to this folder, or a list of them) in the file chooser it opens, then
  waits until the upload ends.
- `{ until }` waits, without moving the story's clock, until the selector shows,
  such as the message a command the page ran sends when it ends.
- `{ scroll, block }` scrolls the panes holding the element until it is at the
  view's `"start"`, `"center"` or `"end"`; with `inline` (`"start"` or `"end"`)
  it scrolls them sideways too.
- `{ caption, at }` shows the state as it is, with a line of text over it, at
  the top or bottom, away from what it points at, and, with `at` (a selector),
  an arrow to that element. It shows for its `hold`, or long enough to read: 1.2
  seconds and 0.3 more per word, at least 2.
- `{ claude: [...] }` applies Claude's work, one operation or a list: `reply`
  (text with tag lines), `thread`, `ask`, `settle` and `file` (the arguments of
  the model's tools), `working` (whether a turn runs), `wait` (story time that
  passes, such as `"3m"`), `says` (a message from the person typed elsewhere),
  `share` (files, by their path in the session's shared folder, with their
  text), `started` (a background task, by its `id` and `description`, which a
  thread's `blocked_by` can then name) and `ended` (a background task's `id` and
  `how` it ended).
- `{ desktop: [...], phone: [...] }` runs steps in one layout only, where a
  phone gets somewhere a different way.

The script's `session` is the session the tour plays, and `others` are more
sessions for the entry page to list. Each has an id, a name, a folder, its
history as `before` (steps of `claude`'s kind, played before the tour starts),
and `ago`, how long before the tour that history happened (an hour unless
given).

A message the page sends starts a turn and marks Claude working; the next
`claude` step answers it. The session's files for a ` ```diff-files ` block are
in the script's `files`, written into a scratch copy of the project before the
run.

The session lets the page run commands, as the plugin's `commands` setting does,
and a command runs for real in that scratch copy. The server runs under a shim
that maps the session's folder in the story (`cwd`, which does not exist) to the
scratch copy, so the page shows the story's folder. A path in Claude's reply
that names one of those files, such as `ledger/importer.py:21`, is a link that
opens it in the page.
