# Agent commands in the window's terminals

An agent's ACP `terminal/create` runs in one of the window's own integrated terminals (`src/vscode/adapters/shellSpawner.ts`).
That puts the command wherever the developer's files are: a dev container, an SSH host, or this machine. The extension is
a UI extension, so `child_process` would run on the developer's laptop instead.

## How a command runs

The terminal is given one line (`trackedLine` in `src/core/shellLine.ts`):

```
sh -c '<tracker>' zt-run <cwd> /tmp/zt-term-<random> env PAGER=cat GIT_PAGER=cat … <command> <args…>
```

The tracker `cd`s into the directory and runs the command with output piped through `tee`. It writes three files:

| file | when | used for |
|---|---|---|
| `<stem>.log` | from the first byte | the output the agent reads; polled with `workspace.fs` |
| `<stem>.exit` | the command returned (renamed into place whole) | the exit code; the job is done |
| `<stem>.idle` | the pipe drained and the shell is back at its prompt | the terminal can take the next command |

**Why not shell integration.** The extension used to wait for `onDidEndTerminalShellExecution` and read `execution.read()`.
Two things broke that in a real session (zip-ties handoff, 2026-11-05):

- After about a dozen commands, fresh terminals missed the 10 s shell-integration handshake, and every later command was
  refused.
- A job that detached a child (`(nohup x > log &); sleep 20; tail log`) was reported finished at once, with no output.

Shell integration is still used to *send* the line when it is ready within 5 s. Otherwise the line is typed with
`sendText`, and nothing depends on its markers.

Output goes through a pipe, not the terminal, so pagers, colours and `less` keypad modes stay off. The person still sees
everything in the terminal through `tee`.

## Terminal lifetime

Terminals are kept per agent, at most 10 per window.

- **idle**: at most 2 are kept.
- **running**: a command is in it.
- **draining**: the command ended but a detached child still holds its output. The child keeps running; the terminal
  shows its output.

A command hands its terminal back when `.idle` appears, whether or not the agent ever releases the job. At the cap, an
idle terminal goes first, then the longest-draining one. If all 10 are running commands, the new command is refused with
a message saying so. A terminal that never starts the command within 20 s is closed, and the command is tried once in a
fresh terminal.

`terminal/release` and `terminal/kill` on a running command close its terminal, which hangs up the command. The job
registry keeps the output of at most 32 finished jobs an agent never released.
