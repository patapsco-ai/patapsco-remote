import { mergeTrailEntry } from '../chat/trail.js';
import type { PanelMessage, ToolCallView, TrailEntry } from '../chat/types.js';
import { blockText, type ContentBlock, type SessionUpdate } from './protocol.js';
import { AcpTurnFolder } from './sessionStream.js';

/**
 * Folds a `session/load` replay into stored messages. The agent replays user
 * and agent chunks interleaved with no turn boundary of its own, so a user
 * chunk after agent output is what ends a turn.
 */
export class AcpTranscriptCollector {
  private readonly out: PanelMessage[] = [];
  private user?: PanelMessage;
  private assistant?: PanelMessage;
  private folder?: AcpTurnFolder;
  private n = 0;

  constructor(private readonly idPrefix: string) {}

  apply(update: SessionUpdate): void {
    if (update.sessionUpdate === 'user_message_chunk') {
      this.closeAssistant();
      const text = blockText((update as { content?: ContentBlock }).content);
      if (!text) return;
      if (!this.user) this.out.push(this.user = { id: this.nextId(), role: 'user', content: '' });
      this.user.content += text;
      return;
    }
    this.turn().apply(update);
  }

  finish(): PanelMessage[] {
    this.closeAssistant();
    return this.out;
  }

  private nextId(): string {
    return `${this.idPrefix}-${this.n++}`;
  }

  private turn(): AcpTurnFolder {
    if (this.folder) return this.folder;
    this.user = undefined;
    const msg: PanelMessage = { id: this.nextId(), role: 'assistant', content: '' };
    this.out.push(msg);
    this.assistant = msg;
    this.folder = new AcpTurnFolder({
      onContentDelta: (t) => { msg.content += t; },
      onThoughts: (thoughts) => { msg.thoughts = thoughts; },
      onToolCalls: (calls: ToolCallView[]) => { msg.tool_calls = calls; },
      onTrail: (field, kind, entries: TrailEntry[], label) => {
        const trails = msg.trails ??= {};
        const group = trails[field] ??= { kind, label, entries: [] };
        for (const e of entries) {
          const i = group.entries.findIndex((x) => x.id === e.id);
          if (i >= 0) group.entries[i] = mergeTrailEntry(group.entries[i], e);
          else group.entries.push(e);
        }
      },
    });
    return this.folder;
  }

  private closeAssistant(): void {
    this.folder?.flush();
    if (this.assistant) this.assistant.agentContentLength = this.assistant.content.length;
    this.folder = undefined;
    this.assistant = undefined;
  }
}
