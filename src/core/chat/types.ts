export interface ToolCallView {
  id: string;
  name: string;
  arguments: string;
  result?: string;
  /** Byte-for-byte what the model was shown. Re-deriving it discards the KV cache. */
  sent?: string;
  status?: 'pending' | 'running' | 'done' | 'error';
  error?: string;
  round?: number;
  at?: number;
  /** Shared with thoughts: which came first at the same `at`. */
  order?: number;
  kind?: string;
  locations?: Array<{ path: string; line?: number | null }>;
}

export interface ThoughtView {
  text: string;
  at: number;
  order: number;
}

export interface TrailEntry {
  id: string;
  name?: string;
  args?: string;
  status?: string;
  ok?: boolean;
  summary?: string;
  result?: string;
  at?: number;
  round?: number;
}

export interface TrailGroup {
  kind: string;
  label?: string;
  entries: TrailEntry[];
}

export interface Attachment {
  name: string;
  mime: string;
  bytes: number;
  b64: string;
}

export interface PanelMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  attachments?: Attachment[];
  tool_calls?: ToolCallView[];
  thoughts?: ThoughtView[];
  trails?: Record<string, TrailGroup>;
  _streaming?: boolean;
  error?: boolean;
  /** Host-authored spans in `content`; replay cuts them out. Spans, not a
   *  truncation point, because a note can land mid-turn. */
  hostNotes?: Array<{ at: number; length: number }>;
  agentContentLength?: number;
  /** A prompt a gateway delivered into the session (another agent, a channel, a schedule), not typed here. */
  injected?: boolean;
  /** The gateway's own plumbing in a delivered prompt (an editor attaching): a collapsed line, not a message. */
  notice?: string;
  /** Which window and person said it, when a conversation has several (zip-ties `_meta`). */
  client?: { name?: string; workspace?: string | null };
  from?: { id?: string; name?: string };
}
