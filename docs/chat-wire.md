# Chat panel wire

The chat panel (`assets/chat/chat.js`) used to get the whole assistant message on every streamed update: each
thinking token, text chunk and tool status re-sent every tool's full output, twice (`result` and `sent`). A Codex
turn with ~8,000 thinking chunks and ~150 tool calls posted about 5 GB into each panel in five minutes, and the
panel's renderer died (a flat gray view; every window following the conversation at once). A replay of that turn's
shape posts 7.8 GB the old way and 2.5 MB now.

Now each panel has a feed in the zip-ties-client host (`src/host/chat/wire.rs`), which remembers what that panel
holds:

| Field | Meaning |
|---|---|
| `_contentFrom: n` | `content` continues the held text at length n |
| `_toolsKept: n`, `_thoughtsKept: n` | the held list's first n entries stand; the list sent follows them |
| `{ id, _keep: true }` / `{ order, _keep: true }` | that entry is unchanged |
| thought `_from: n` | `text` continues the held thought at length n |
| tool `resultSize` | `result` is the first and last 16 KB of an output this long |

`assets/chat/wire.js` rebuilds the message. When it cannot (the panel dropped a patch, or reloaded), it posts
`resync`, and the host resets the wire and sends a full state. Updates are not batched: only what lands in one
tick is merged, and the panel paints at most once per animation frame. "Open full output" on a capped tool card
opens the whole output in an editor tab (`toolOutput`).

The panel also drew too much: each frame rebuilt the streaming turn's HTML whole, every tool card's input and
output and every thought's text (twice, once inside the dot's `data-meta`), even inside a closed Worked fold. A
turn of 150 calls and 150 long thoughts drew 3.0 MB per frame; with both windows' panels in one renderer the
process climbed to ~3.9 GB and died. A closed Worked fold, tool card or thought now draws its summary only
(`data-lazy`) and builds its body when opened; the dot carries a text's length, not the text. The same turn draws
1.2 KB (`test/ui/smoke.mjs`).
