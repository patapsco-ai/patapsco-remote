import { mergeTrailEntry } from '../chat/trail.js';
import type { PanelMessage, ToolCallView, TrailEntry } from '../chat/types.js';
import { blockText, type AvailableCommand, type ContentBlock, type RequestPermissionRequest, type SessionUpdate } from '../acp/protocol.js';
import { AcpTurnFolder } from '../acp/sessionStream.js';
import { policyLine, type PolicyNote } from './policy.js';

/** One `_zipties/replay` frame: a recorded JSON-RPC message and which way it went. */
export interface ReplayRow {
  seq: number;
  direction: 'north_to_south' | 'south_to_north' | 'internal' | string;
  ts?: string;
  message: Record<string, unknown>;
}

export interface UnansweredRequest {
  id: unknown;
  method: string;
  params: unknown;
}

export interface ReplayResult {
  messages: PanelMessage[];
  /** The last prompt has no reply yet: the agent is still on that turn. */
  inflight: boolean;
  /** Agent→client requests nobody answered (permission prompts a closed tab was shown). */
  unanswered: UnansweredRequest[];
  commands?: AvailableCommand[];
}

/** Gateway-delivered prompts (a message from another agent, a channel, a schedule) carry ids the client never minted. */
export function isInjectedPromptId(id: unknown): boolean {
  return typeof id === 'string' && id.startsWith('zt-msg');
}

// A block addressed to the agent only (zip-ties' briefings) is not the person's words.
const forUser = (b: ContentBlock & { annotations?: { audience?: string[] } }): boolean =>
  !b?.annotations?.audience || b.annotations.audience.includes('user');

export function promptText(prompt: unknown): string {
  if (!Array.isArray(prompt)) return '';
  return (prompt as ContentBlock[]).filter(forUser).map(blockText).filter(Boolean).join('\n');
}

/** What zip-ties says about a prompt in `_meta`, the same fields its own chat reads. */
export function promptMeta(params: unknown): Pick<PanelMessage, 'notice' | 'client' | 'from'> & { queued: boolean } {
  const meta = ((params as { _meta?: Record<string, unknown> } | undefined)?._meta ?? {});
  const notices = meta['zip-ties/notices'];
  const n = Array.isArray(notices) && notices.length ? notices[0] as { source?: string; label?: string } : undefined;
  const notice = n
    ? n.source === 'editor' ? (n.label === 'detached' ? 'Editor left this chat' : 'Editor attached to this chat') : `${n.source || 'Gateway'} notice`
    : undefined;
  const client = meta['zip-ties/client'] as PanelMessage['client'];
  const from = meta['zip-ties/from'] as PanelMessage['from'];
  const queued = meta['zip-ties/queued'];
  return { notice, client: client?.name ? client : undefined, from: from?.id ? from : undefined, queued: Array.isArray(queued) && queued.length > 0 };
}

export function promptAttachments(prompt: unknown): PanelMessage['attachments'] {
  if (!Array.isArray(prompt)) return undefined;
  const out: NonNullable<PanelMessage['attachments']> = [];
  for (const b of prompt as ContentBlock[]) {
    if ((b.type === 'image' || b.type === 'audio') && b.data) {
      out.push({ name: b.type, mime: b.mimeType, bytes: Math.floor(b.data.length * 3 / 4), b64: b.data });
    }
  }
  return out.length ? out : undefined;
}

/** `hostNotes` keeps the line out of the agent's own text. */
export function appendHostNote(msg: PanelMessage, text: string): void {
  (msg.hostNotes ??= []).push({ at: msg.content.length, length: text.length + 6 });
  msg.content += `\n\n_${text}_\n\n`;
}

/** Binds an assistant message to a folder so streamed updates land in it. */
export function folderInto(msg: PanelMessage, onChange?: () => void): AcpTurnFolder {
  return new AcpTurnFolder({
    onContentDelta: (t) => { msg.content += t; onChange?.(); },
    onThoughts: (thoughts) => { msg.thoughts = thoughts; onChange?.(); },
    onToolCalls: (calls: ToolCallView[]) => { msg.tool_calls = calls; onChange?.(); },
    onTrail: (field, kind, entries: TrailEntry[], label) => {
      const trails = msg.trails ??= {};
      const group = trails[field] ??= { kind, label, entries: [] };
      for (const e of entries) {
        const i = group.entries.findIndex((x) => x.id === e.id);
        if (i >= 0) group.entries[i] = mergeTrailEntry(group.entries[i], e);
        else group.entries.push(e);
      }
      onChange?.();
    },
  });
}

export function foldReplay(rows: ReplayRow[], idPrefix: string): ReplayResult {
  const messages: PanelMessage[] = [];
  const asked = new Map<string, UnansweredRequest>();
  let commands: AvailableCommand[] | undefined;
  let n = 0;
  let assistant: PanelMessage | undefined;
  let folder: AcpTurnFolder | undefined;
  let openPrompt: unknown;

  const close = (): void => {
    folder?.flush();
    if (assistant) {
      assistant.agentContentLength = assistant.content.length;
      assistant._streaming = undefined;
    }
    assistant = undefined;
    folder = undefined;
    openPrompt = undefined;
  };
  const turn = (): AcpTurnFolder => {
    if (folder) return folder;
    assistant = { id: `${idPrefix}-${n++}`, role: 'assistant', content: '', _streaming: true };
    messages.push(assistant);
    folder = folderInto(assistant);
    return folder;
  };

  for (const row of [...rows].sort((a, b) => a.seq - b.seq)) {
    const m = row.message || {};
    const method = typeof m.method === 'string' ? m.method : undefined;
    const id = m.id;
    const params = m.params as Record<string, unknown> | undefined;
    if (row.direction === 'north_to_south') {
      if (method === 'session/prompt') {
        close();
        const { queued, ...meta } = promptMeta(params);
        messages.push({
          id: `${idPrefix}-${n++}`, role: 'user', content: promptText(params?.prompt), ...meta,
          attachments: promptAttachments(params?.prompt), ...(isInjectedPromptId(id) && !queued ? { injected: true } : {}),
        });
        turn();
        openPrompt = id;
      } else if (!method && id !== undefined) {
        asked.delete(String(id));
      }
      continue;
    }
    if (row.direction === 'internal' && method === '_zipties/policy') {
      const line = policyLine(params as PolicyNote);
      if (assistant) appendHostNote(assistant, line);
      else messages.push({ id: `${idPrefix}-${n++}`, role: 'assistant', content: `_${line}_`, hostNotes: [{ at: 0, length: line.length + 2 }] });
      continue;
    }
    if (row.direction !== 'south_to_north') continue;
    if (method === 'session/update') {
      const update = params?.update as SessionUpdate | undefined;
      if (!update) continue;
      if (update.sessionUpdate === 'available_commands_update') {
        commands = (update as { availableCommands?: AvailableCommand[] }).availableCommands ?? [];
        continue;
      }
      if (update.sessionUpdate === 'user_message_chunk') continue;
      turn().apply(update);
      continue;
    }
    if (method && id !== undefined) {
      asked.set(String(id), { id, method, params });
      continue;
    }
    if (!method && id !== undefined && ('result' in m || 'error' in m)) {
      if (openPrompt !== undefined && id === openPrompt) close();
    }
  }
  const inflight = openPrompt !== undefined;
  if (!inflight) close();
  return { messages, inflight, unanswered: [...asked.values()], commands };
}

export function isPermissionRequest(req: UnansweredRequest): req is UnansweredRequest & { params: RequestPermissionRequest } {
  return req.method === 'session/request_permission';
}
