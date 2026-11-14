# haskell

Haskell support for Claude Code. Claude reads code through
haskell-language-server (types on hover, definitions, references, symbols), and
calls a `ghcid` tool when it wants to know whether the code compiles. ghcid
reloads the project in the background as files change. The tool returns its
latest errors and warnings, waiting for a reload in progress, so an answer
always covers the last edit. Errors are not pushed after every edit: work in
progress is usually incomplete, and Claude asks when it is ready.

## Install

```
claude plugin marketplace add jmcarthur/claude-plugins
claude plugin install haskell@jmcarthur
```

Then run `/reload-plugins` in each open session. The
[top-level README](../README.md#install) covers updating.

The plugin needs two programs on the `PATH`:

- `haskell-language-server-wrapper`, with a build for your GHC, for example from
  `ghcup install hls`.
- A ghcid with the diagnostics request. Until it is released upstream, install
  the fork:

  ```
  git clone https://github.com/jmcarthur/ghcid
  cd ghcid
  cabal install --overwrite-policy=always
  ```

  To keep another ghcid on the `PATH`, set `GHCID` to the fork's executable
  instead (see Settings).

## Quick start

1. Open a Haskell project: a folder with a `*.cabal`, `cabal.project`,
   `stack.yaml` or `.ghcid` file. The session may also start elsewhere, such as
   in another clone of the project: each file is served by its own project.
2. Work as usual. When Claude first reads or edits a Haskell file, the plugin
   starts ghcid for that project in the background.
3. Claude calls `ghcid` when it wants the state of the build, and gets a report
   such as:

   ```
   1 error, 1 warning (12 modules)

   src/Shapes/Area.hs:21:23: error: [GHC-83865]
       • Couldn't match type '[Char]' with 'Double'
   ...
   ```

   or `All good (12 modules)`.

## How it works

- **Projects.** A file's project root is the nearest folder upward with a
  `cabal.project` or `stack.yaml` file, else the nearest with a `*.cabal` or
  `.ghcid` file. A package inside a cabal project so belongs to the project, as
  cabal sees it. The language servers and ghcid both go by this root.
- **Navigation.** Claude's LSP tool offers hover, go to definition, references,
  document and workspace symbols, and the call hierarchy on Haskell files.
  Claude Code starts one language server, rooted at the session's folder, and
  haskell-language-server works out a file's build settings from its own root,
  so it would answer nothing for a file of another project. The plugin's
  language server is therefore `haskell-lsp`, which runs one
  haskell-language-server per project root, from the first time a file of that
  project is opened, and sends each file's requests there; workspace symbols
  come from every running one. A server idle for 10 minutes stops, and starts
  again, with the project's open files, when one of them is next asked about.
  When haskell-language-server cannot load a file's project, a request about
  that file gets the load error rather than an empty answer. The plugin sets the
  server's `diagnostics` option to `false`, so that Claude Code does not push
  the server's errors into the conversation after each edit.
- **The `ghcid` tool.** It takes an optional path, a file or folder in the
  project, and defaults to the session's folder. The report lists errors first,
  then warnings, and is cut at about 8000 characters with a count of what was
  left out. When the warnings do not all fit in full, each gets one line: its
  place, GHC's code and flag, and the first line of its text. When the project
  fails to load (a cabal error, say), the report is ghcid's output, which starts
  with the command it ran.
- **One ghcid per project.** The plugin's `haskell-ghcid` command starts a small
  supervisor in the background that runs
  `ghcid --server --server-socket SOCKET`, with `--reload` on each top-level
  folder that holds Haskell sources. Without those, an edit to a module that is
  not loaded, because a module it imports failed, would not start a reload.
  Several sessions in one project share its ghcid.
- **What ghcid loads.** In a cabal project, ghcid runs `haskell-ghcid repl`,
  which loads every local component of the project in one GHCi:
  `cabal repl --enable-multi-repl` with each library, executable, and enabled
  test suite and benchmark of every local package as a target. It finds them in
  cabal's plan (`dist-newstyle/cache/plan.json`, after
  `cabal build --dry-run all` when a cabal file is newer than the plan), and
  works again from the plan whenever ghcid restarts for a change to a cabal
  file. It leaves out a component with a `build-tool-depends` on an executable
  of the project, which `cabal repl` would have to build first, and says so in
  ghcid's output. With cabal-install before 3.12 or GHC before 9.4, which cannot
  load several components in one GHCi, it runs plain `cabal repl`. A `.ghcid`
  file in the root replaces all this, and a stack project gets ghcid's own
  `stack ghci`.
- **Waiting for the reload.** The tool asks the server for its diagnostics, and
  the server answers once no reload is running and none is waiting to start, so
  a check right after an edit gets the reload that covers it. The first check in
  a project waits while ghcid loads it, up to 280 seconds.
- **Stopping.** The supervisor stops ghcid 5 minutes after the last Claude Code
  process that used the project exits. `haskell-ghcid stop` stops it at once.
- **A prompt section** tells Claude to call `ghcid` instead of running
  `cabal build` or `cabal repl` to check the code, and to read code with the LSP
  tool.

Each project's server keeps its socket, its log (`ghcid.log`, ghcid's output)
and the processes that use it in
`~/.claude/haskell/servers/<hash of the root>/`.

Memory: haskell-language-server takes 1 to 2 GB on a mid-sized project, for each
project in use, and ghcid's GHCi about 1 GB more per project.

## Settings

| Variable             | Default             | Meaning                                                         |
| -------------------- | ------------------- | --------------------------------------------------------------- |
| `GHCID`              | `ghcid` on the PATH | The ghcid to run.                                               |
| `HASKELL_PLUGIN_DIR` | `~/.claude/haskell` | Where the servers keep their files.                             |
| `HASKELL_GHCID_IDLE` | 300                 | Seconds ghcid stays up after the last Claude Code process ends. |
| `HASKELL_LSP_IDLE`   | 600                 | Seconds a project's haskell-language-server stays up unused.    |

To change what ghcid loads, write a `.ghcid` file in the project root, as for
ghcid on its own. For example, to load only two libraries of a package:

```
--command "cabal repl --enable-multi-repl shapes:lib:shapes shapes:lib:shapes-draw"
```

Leave out `-fno-code` when a command loads several components. With it, GHC 9.14
makes GHCi import the first loaded module after each load, and when that module
is one a component does not expose (a test suite's module, say), the import
fails, and so does every later change to GHCi's scope, which ghcid needs.

The command `haskell-ghcid` (on the session's `PATH`) also runs by hand:
`haskell-ghcid check [PATH]`, `haskell-ghcid start [PATH]` and
`haskell-ghcid stop [PATH]`.
