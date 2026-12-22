import type { CommandInfo } from "claude-code";

// The slash commands the page may run in a session. Claude Code runs one that a plugin asks for as if the
// person typed it, so one that opens a panel or a question in the terminal waits there for a person, and
// holds every message the page sends after it. No field of the engine's list tells such a command, so its
// own commands run from the page only when they are named here, checked in a scratch session on Claude Code
// 2.1.355; plugins' commands, skills and MCP prompts print or start a turn, and all run.

// Claude Code's commands that do their work without a panel.
const RUNS = new Set([
  "branch",
  "clear",
  "compact",
  "context",
  "exit",
  "list-agents",
  "output-style",
  "reload-plugins",
  "reload-skills",
]);
// Those that do with an argument, and open a panel, or act on the terminal's own computer, without one.
const RUNS_WITH_ARGS = new Set([
  "color",
  "effort",
  "export",
  "goal",
  "model",
  "rename",
]);
// The skills that ship with Claude Code, which start a turn.
const SKILLS = new Set([
  "batch",
  "claude-api",
  "code-review",
  "dataviz",
  "debug",
  "deep-research",
  "design-sync",
  "doctor",
  "fewer-permission-prompts",
  "init",
  "keybindings-help",
  "loop",
  "plugin-authoring",
  "run",
  "run-skill-generator",
  "schedule",
  "security-review",
  "simplify",
  "update-config",
  "verify",
  "workflow-authoring",
]);

// One command as the page lists it: `terminal` when it needs the terminal, always or without an argument.
export type SlashCommand = {
  name: string;
  description: string;
  terminal?: "always" | "bare";
};

// A command's name as the page may send it, and the most of a description or an output the store keeps.
export const SLASH_NAME = /^[A-Za-z0-9_][\w:.-]{0,99}$/;
const DESCRIPTION_MAX = 100;
export const OUTPUT_MAX = 20_000;

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

export const slashCommands = (
  listed: readonly Pick<CommandInfo, "name" | "description" | "source">[],
): SlashCommand[] =>
  listed
    .filter((c) => SLASH_NAME.test(c.name) && !c.name.startsWith("__"))
    .map(({ name, description, source }) => ({
      name,
      description: clip(description, DESCRIPTION_MAX),
      ...(source !== "builtin" || RUNS.has(name) || SKILLS.has(name)
        ? {}
        : { terminal: RUNS_WITH_ARGS.has(name) ? "bare" : "always" }),
    }));

export const clipOutput = (text: string) => clip(text, OUTPUT_MAX);
