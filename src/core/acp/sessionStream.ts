import type { ThoughtView, ToolCallView, TrailEntry } from '../chat/types.js';
import { blockText, type ContentBlock, type PlanEntry, type SessionUpdate, type ToolCall, type ToolCallContent, type ToolCallStatus } from './protocol.js';

export interface AcpStreamHooks {
  onContentDelta?: (text: string) => void;
  onThoughts?: (thoughts: ThoughtView[]) => void;
  onToolCalls?: (calls: ToolCallView[]) => void;
  onTrail?: (field: string, kind: string, entries: TrailEntry[], label?: string) => void;
}

function mapStatus(s: ToolCallStatus | undefined): ToolCallView['status'] {
  switch (s) {
    case 'in_progress': return 'running';
    case 'completed': return 'done';
    case 'failed': return 'error';
    case 'cancelled': return 'error';
    case 'pending': return 'pending';
    default: return 'running';
  }
}

export function toolResultText(call: ToolCall): string | undefined {
  const parts: string[] = [];
  for (const c of call.content || []) {
    if (c.type === 'content') {
      const t = blockText(c.content);
      if (t) parts.push(t);
      else if (c.content?.type === 'image') parts.push(`[image ${c.content.mimeType}]`);
    } else if (c.type === 'diff') {
      parts.push(`--- ${c.path}\n${c.newText}`);
    } else if (c.type === 'terminal') {
      parts.push(`[terminal ${c.terminalId}]`);
    }
  }
  if (parts.length) return parts.join('\n');
  if (call.rawOutput !== undefined) {
    return typeof call.rawOutput === 'string' ? call.rawOutput : JSON.stringify(call.rawOutput);
  }
  return undefined;
}

/** hermes omits rawInput for tools whose title already carries the command. */
function toolArgs(call: ToolCall): string {
  const raw = call.rawInput;
  if (raw === undefined || raw === null) return '';
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'object' && !Object.keys(raw as object).length) return '';
  try { return JSON.stringify(raw); } catch { return ''; }
}

const TURN_CONTENT = new Set(['agent_message_chunk', 'agent_thought_chunk', 'agent_message', 'agent_thought', 'tool_call',
  'tool_call_update', 'tool_call_content_chunk', 'plan', 'plan_update']);

/** Only these start a turn someone else began; a usage or mode update between turns must not leave the chat busy. */
export function isTurnContent(update: SessionUpdate): boolean {
  return TURN_CONTENT.has(update.sessionUpdate);
}

export class AcpTurnFolder {
  private readonly calls = new Map<string, ToolCallView & { seq: number }>();
  private readonly thoughts: ThoughtView[] = [];
  private thinking = false;
  private seq = 0;
  private round = 0;
  private contentLen = 0;
  private callsThisRound = false;
  private progressSinceCalls = false;

  constructor(private readonly hooks: AcpStreamHooks) {}

  apply(update: SessionUpdate): void {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_message':
        this.emit(blockText((update as { content?: ContentBlock }).content));
        return;
      case 'agent_thought_chunk':
      case 'agent_thought':
        this.think(blockText((update as { content?: ContentBlock }).content));
        return;
      case 'tool_call':
        this.announce(update as unknown as ToolCall);
        return;
      // v2 folds creation into the update; `refine` announces an unknown id.
      case 'tool_call_update':
        this.refine(update as unknown as ToolCall);
        return;
      case 'tool_call_content_chunk':
        this.appendContent(update as unknown as { toolCallId?: string; content?: ToolCallContent });
        return;
      case 'plan':
        this.plan((update as { entries?: PlanEntry[] }).entries || []);
        return;
      case 'plan_update':
        this.plan((update as { plan?: { entries?: PlanEntry[] } }).plan?.entries || []);
        return;
      default:
        return;
    }
  }

  flush(): void {
    this.thinking = false;
    for (const call of this.calls.values()) {
      if (call.status === 'running' || call.status === 'pending') call.status = 'done';
    }
    if (this.calls.size) this.hooks.onToolCalls?.(this.snapshot());
  }

  private emit(text: string): void {
    if (!text) return;
    this.thinking = false;
    this.hooks.onContentDelta?.(text);
    this.contentLen += text.length;
    if (this.callsThisRound) this.progressSinceCalls = true;
  }

  private think(text: string): void {
    if (!text) return;
    const last = this.thoughts[this.thoughts.length - 1];
    if (this.thinking && last) last.text += text;
    else this.thoughts.push({ text, at: this.contentLen, order: this.seq++ });
    this.thinking = true;
    if (this.callsThisRound) this.progressSinceCalls = true;
    this.hooks.onThoughts?.(this.thoughts.map((t) => ({ ...t })));
  }

  private announce(call: ToolCall): void {
    if (!call.toolCallId) return;
    if (!this.calls.has(call.toolCallId)) this.thinking = false;
    if (this.callsThisRound && this.progressSinceCalls) {
      this.round++;
      this.progressSinceCalls = false;
    }
    this.callsThisRound = true;
    const existing = this.calls.get(call.toolCallId);
    if (existing) { this.refine(call); return; }
    this.calls.set(call.toolCallId, {
      seq: this.seq++,
      id: call.toolCallId,
      name: call.title || call.kind || 'tool',
      arguments: toolArgs(call),
      status: mapStatus(call.status),
      round: this.round,
      at: this.contentLen,
      ...(call.kind ? { kind: call.kind } : {}),
      ...(call.locations?.length ? { locations: call.locations } : {}),
    });
    this.hooks.onToolCalls?.(this.snapshot());
  }

  private refine(call: ToolCall): void {
    if (!call.toolCallId) return;
    let slot = this.calls.get(call.toolCallId);
    if (!slot) {
      this.announce(call);
      slot = this.calls.get(call.toolCallId);
      if (!slot) return;
    }
    if (call.title) slot.name = call.title;
    if (call.kind) slot.kind = call.kind;
    if (call.locations?.length) slot.locations = call.locations;
    if (call.rawInput !== undefined) slot.arguments = toolArgs(call);
    if (call.status) slot.status = mapStatus(call.status);
    const result = toolResultText(call);
    if (result !== undefined) {
      slot.result = result;
      slot.sent = result;
    }
    if (slot.status === 'error' && !slot.error) slot.error = slot.result || 'tool call failed';
    if (slot.status === 'done' || slot.status === 'error') this.progressSinceCalls = true;
    this.hooks.onToolCalls?.(this.snapshot());
  }

  private appendContent(update: { toolCallId?: string; content?: ToolCallContent }): void {
    if (!update.toolCallId || !update.content) return;
    let slot = this.calls.get(update.toolCallId);
    if (!slot) {
      this.announce({ toolCallId: update.toolCallId } as ToolCall);
      slot = this.calls.get(update.toolCallId);
      if (!slot) return;
    }
    const text = toolResultText({ toolCallId: update.toolCallId, content: [update.content] } as ToolCall);
    if (text === undefined) return;
    slot.result = (slot.result ?? '') + text;
    slot.sent = slot.result;
    this.hooks.onToolCalls?.(this.snapshot());
  }

  private plan(entries: PlanEntry[]): void {
    if (!entries.length) return;
    this.thinking = false;
    this.hooks.onTrail?.('acp.plan', 'tool_trail', entries.map((e, i) => ({
      id: `plan:${i}`,
      name: `plan ${i + 1}`,
      args: e.content,
      status: e.status === 'completed' ? 'done' : e.status === 'in_progress' ? 'running' : 'pending',
      at: this.contentLen,
      round: this.round,
    })), 'Plan');
  }

  private snapshot(): ToolCallView[] {
    return [...this.calls.values()]
      .sort((a, b) => a.seq - b.seq)
      .map(({ seq, ...view }) => ({ ...view, order: seq }));
  }
}
