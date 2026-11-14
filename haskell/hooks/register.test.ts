import { expect, test, type TestBody } from "claude-code/testing";

const compose = ($: Parameters<TestBody>[0], traits: string[]) =>
  $.prompt.compose({
    model: "claude-opus-5-5",
    promptModel: "claude-opus-5-5",
    surfaces: [],
    tools: [],
    outputStyle: null,
    traits,
  } as never);

test("the system prompt points to the ghcid tool and the LSP tool, except in a bare prompt", async ($, on) => {
  on("prompt.compose", async () => ({ sections: [] }));
  const section = (await compose($, [])).sections[0]!;
  expect(section).toEqual(
    expect.objectContaining({
      id: "haskell:tools",
      text: expect.stringContaining(
        "call the `mcp__haskell__ghcid` tool instead of running `cabal build` or `cabal repl`",
      ),
    }),
  );
  expect(section.text).toContain("use the LSP tool");
  expect(section.text).toContain("Errors are not reported after each edit");
  expect((await compose($, ["bare"])).sections).toEqual([]);
});

// A stand-in for the engine below the plugin: the commands run, with what `haskell-ghcid` prints, and the
// tools registered.
function engine(on: Parameters<TestBody>[1]) {
  const state = {
    runs: [] as string[][],
    registered: [] as { name: string; inputSchema?: unknown }[],
    check: { exitCode: 0, stdout: "All good (3 modules)\n", stderr: "" },
  };
  on("session.start", async ($, e) => ({ cwd: e.cwd }));
  on("tool.register", async ($, e) => {
    state.registered.push(e as never);
    return { value: { tool: `mcp__haskell__${e.name}` } } as never;
  });
  on("process.run", async ($, e) => {
    const argv = [...e.argv];
    state.runs.push(argv);
    const out =
      argv[3] === "check"
        ? state.check
        : { exitCode: 0, stdout: "", stderr: "" };
    return {
      value: { ...out, isStdoutTruncated: false, isStderrTruncated: false },
    };
  });
  on("tool.call", async ($, e) =>
    e.tool === "Edit" && e.file_path.endsWith("Denied.hs")
      ? { deny: "no" }
      : { result: "ok" },
  );
  return state;
}

const sessionStart = ($: Parameters<TestBody>[0]) =>
  $.session.start({ cwd: "/work", surface: "terminal", isInteractive: true });

test("a session start sets the exec bit of the command and registers the ghcid tool", async ($, on) => {
  const state = engine(on);
  await sessionStart($);
  expect(state.runs[0]).toEqual([
    "chmod",
    "a+x",
    expect.stringMatching(/\/bin\/haskell-ghcid$/),
  ]);
  expect(state.registered).toEqual([
    expect.objectContaining({
      name: "ghcid",
      inputSchema: {
        type: "object",
        properties: { path: expect.objectContaining({ type: "string" }) },
      },
    }),
  ]);
});

test("the tool runs the check, for the given path or the session's directory, and returns its report", async ($, on) => {
  const state = engine(on);
  const called = await $.tool.call({ tool: "mcp__haskell__ghcid" } as never);
  expect(called.result).toBe("All good (3 modules)");
  expect(called.isError ?? false).toBe(false);
  expect(state.runs.at(-1)).toEqual([
    "python3",
    "-I",
    expect.stringMatching(/\/bin\/haskell-ghcid$/),
    "check",
  ]);
  await $.tool.call({
    tool: "mcp__haskell__ghcid",
    path: "lib/shapes",
  } as never);
  expect(state.runs.at(-1)?.slice(3)).toEqual(["check", "lib/shapes"]);
});

test("a failed check is an error that carries the command's message", async ($, on) => {
  const state = engine(on);
  state.check = {
    exitCode: 1,
    stdout: "",
    stderr: "ghcid is not installed, or not on the PATH.\n",
  };
  const called = await $.tool.call({ tool: "mcp__haskell__ghcid" } as never);
  expect(called.isError).toBe(true);
  expect(called.result).toBe("ghcid is not installed, or not on the PATH.");
});

test("reading or editing a Haskell file starts its project's ghcid once per folder", async ($, on) => {
  const state = engine(on);
  const starts = () =>
    state.runs
      .filter((argv) => argv[3] === "start")
      .map((argv) => argv.slice(2));
  await $.tool.call({
    tool: "Read",
    file_path: "/work/src/Shapes/Area.hs",
  } as never);
  await $.tool.call({
    tool: "Edit",
    file_path: "/work/src/Shapes/Area.hs",
    old_string: "a",
    new_string: "b",
  } as never);
  await $.tool.call({ tool: "Read", file_path: "/work/shapes.cabal" } as never);
  await $.tool.call({ tool: "Read", file_path: "/work/README.md" } as never);
  await $.tool.call({
    tool: "Bash",
    command: "cat src/Shapes/Area.hs",
  } as never);
  await $.tool.call({
    tool: "Edit",
    file_path: "/work/app/Denied.hs",
    old_string: "a",
    new_string: "b",
  } as never);
  expect(starts()).toEqual([
    [
      expect.stringMatching(/\/bin\/haskell-ghcid$/),
      "start",
      "/work/src/Shapes/Area.hs",
    ],
    [
      expect.stringMatching(/\/bin\/haskell-ghcid$/),
      "start",
      "/work/shapes.cabal",
    ],
  ]);
});
