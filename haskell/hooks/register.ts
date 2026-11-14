import type { Register } from "claude-code";

const TOOL = "ghcid";
const TOOL_NAME = "mcp__haskell__ghcid";
const SECTION_ID = "haskell:tools";

const SECTION = `# Haskell

To learn whether Haskell code compiles, call the \`${TOOL_NAME}\` tool instead of running \`cabal build\` or \`cabal repl\`. ghcid reloads the project as files change, and the tool returns the latest errors and warnings, after waiting for a reload in progress. Errors are not reported after each edit: call it when you want to know, such as after a set of edits. To read Haskell code, use the LSP tool: hover for types, goToDefinition, findReferences. The language server takes a while to start, longer the first time in a project; while it says the server is starting, do other work and try the LSP call again later.`;

// The guidance of the prompt section too: a subagent sees the tool's description, not the section.
const DESCRIPTION =
  "Whether Haskell code compiles: the latest errors and warnings of a Haskell project from ghcid, which reloads as files change. Call this instead of running `cabal build` or `cabal repl` to check the code. Waits for a reload in progress, so it covers your last edit. Starts ghcid for the project if it is not running, which can take a while the first time. To read Haskell code, use the LSP tool: hover for types, goToDefinition, findReferences.";

// The command's own wait is 280 s; the call allows a little more, so that the command's message, not a
// timeout of the call, reaches the model.
const CHECK_TIMEOUT_MS = 300_000;

// The files whose reading or editing starts the project's ghcid, so that the first check finds it loaded.
const HASKELL_FILE =
  /\.(hs|lhs|hs-boot|cabal)$|(^|\/)(cabal\.project|stack\.yaml|\.ghcid)$/;
const FILE_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit"]);

const script = (pluginRoot: string) => `${pluginRoot}/bin/haskell-ghcid`;
// Through its interpreter, so that it runs whether or not the install kept its exec bit.
const command = (pluginRoot: string, args: string[]) => [
  "python3",
  "-I",
  script(pluginRoot),
  ...args,
];

function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

export const register: Register = (on) => {
  // The folders whose project this session already asked to start. `start` is cheap when ghcid runs, but a
  // Read of every file need not run it again.
  const warmed = new Set<string>();

  on("session.start", async ($, e, next) => {
    const result = await next(e);
    // A plugin install may drop the exec bit, and the command on the PATH, for Claude's Bash calls, runs
    // only with it.
    await $.process
      .run(["chmod", "a+x", script($.plugin.root)], { timeoutMs: 10_000 })
      .catch(() => undefined);
    await $.tool.register({
      name: TOOL,
      description: DESCRIPTION,
      isDeferred: false,
      inputSchema: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description:
              "A file or folder in the project; the default is the session's directory.",
          },
        },
      },
    });
    return result;
  });

  on("tool.call", { tool: TOOL_NAME }, async ($, e) => {
    const path = typeof e.path === "string" && e.path !== "" ? [e.path] : [];
    const ran = await $.process
      .run(command($.plugin.root, ["check", ...path]), {
        timeoutMs: CHECK_TIMEOUT_MS,
      })
      .catch((err: unknown) => ({
        exitCode: -1,
        stdout: "",
        stderr: `The ghcid check did not finish: ${String(err)}`,
      }));
    if (ran.exitCode === 0) return { result: ran.stdout.trimEnd() };
    return {
      result: (
        ran.stderr.trim() ||
        ran.stdout.trim() ||
        "The ghcid check failed."
      ).trimEnd(),
      isError: true,
    };
  }).catch(($, e, next) => next(e));

  on("tool.call", async ($, e, next) => {
    const result = await next(e);
    if (!FILE_TOOLS.has(e.tool) || result.deny !== undefined) return result;
    const file = (e as { file_path?: unknown }).file_path;
    if (typeof file !== "string" || !HASKELL_FILE.test(file)) return result;
    const folder = dirname(file);
    if (warmed.has(folder)) return result;
    warmed.add(folder);
    // In the background: the start forks the supervisor and returns, but the call need not wait for it.
    void $.process
      .run(command($.plugin.root, ["start", file]), { timeoutMs: 30_000 })
      .catch(() => undefined);
    return result;
  }).catch(($, e, next) => next(e));

  on("prompt.compose", async ($, e, next) => {
    const result = await next(e);
    if (e.traits.includes("bare")) return result;
    return {
      sections: [
        ...result.sections,
        { id: SECTION_ID, text: SECTION, scope: "session" as const },
      ],
    };
  });
};
