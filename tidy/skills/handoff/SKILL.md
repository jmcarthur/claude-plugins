---
name: handoff
description:
  How to write a handoff for tidy's `mcp__tidy__handoff` tool, which replaces
  the session's context with it. Use it whenever you are about to write one, and
  when tidy refuses one. It holds the sections tidy checks for and the rules for
  each.
---

A handoff replaces your context. You write one with the handoff tool; when
Claude Code compacts on its own or the user types `/compact`, a fork of the
session writes one from this text instead. Once the turn ends, the next context
holds a short note from tidy, the handoff and your final message, and nothing
else of the conversation. Write it for that reader: someone as able as you who
saw none of it.

## Before you write it

- Check every claim the handoff will make about the state of the work: run the
  status and test commands, and read what you need, in this turn.
- Put durable facts (a rule the user set for all work, a gotcha of the project
  or its tools) where later sessions find them, such as the project's CLAUDE.md,
  its issue tracker or your memory, as the project's own rules allow, and point
  to them from the handoff.
- Go through every message the user wrote since the last handoff or summary, and
  the instructions that one lists, so that every directive the user gave lands
  under Standing instructions.
- Cover what you had to look up since the last handoff or summary because it
  left it out (with the `tidy:recall` agent, or by reading files or the
  transcript), so that the next context need not look it up again.

## The sections

Write the handoff as Markdown with these sections, in this order, each under its
own `##` heading (`## Goal`, `## Standing instructions`, …). Tidy refuses a
handoff that lacks one; write "None." under a heading with nothing to say.

### Goal

What the user asked for and why, quoted in their words where you can, and what
finishes it.

### Standing instructions

Every directive the user gave in this session, one entry each, numbered I1, I2,
…: limits of scope, things never to do, things always to do, preferences of
style and process, corrections of how you work. Quote each near-verbatim, say
where it came from (when, and about what), and tag it [active], [superseded by
I<n>] or [withdrawn].

### Decisions

Each decision that shapes the work, numbered D1, D2, …: what was decided, who
decided it (the user or you), and why. Write a decision that changed as was →
became → why. A question nobody has decided stays open: put it under Next steps
as waiting, never here as decided.

### State

What is done, each item with how you checked it (the command, and what it
showed). Mark anything you did not check in this turn UNVERIFIED. Point to
commits, files and records rather than copying them.

### In progress

The step you were on, exactly, and any changes not yet saved or recorded.

### Next steps

The steps that were planned, in order, the first one concrete. Add none that
nobody planned. A step that waits on the user still waits: say what it waits
for.

### Dead ends and gotchas

What was tried and failed, and why, so that nobody tries it again; commands that
fail, and the form that works.

### Key files

path:line and one line on each.

## Rules for every section

- Keep Standing instructions and Decisions complete, however long they get.
  Carry every entry of the previous handoff over under its number, retagged if
  it changed; never drop one. Tidy refuses a handoff that leaves out a number
  the previous one had. Keep every other section short.
- Point to what is on disk (files, commits, issues, plans, logs) by path, and
  copy only what a pointer cannot give back: the user's words, exact values, and
  reasons.
- Write no identifier (path, hash, number, name) that you have not seen in this
  session.
- Name each secret and where it lives, never its value.
- If the session has the threads plugin (tools named `mcp__threads__*`), copy
  none of what the threads hold. Name the threads in play and what each waits
  on, and leave their history to `mcp__threads__recall`.

Then call `mcp__tidy__handoff` with the handoff, and end the turn. After the
handoff tidy submits a prompt that says to go on with the handoff's next step,
or your `resume` prompt when you give one. Give `wait: true` only when nothing
must start the session at once, such as at a stop at a usage limit.
