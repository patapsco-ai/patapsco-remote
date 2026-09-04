import type { PanelMessage } from './types.js';

/** Every field the panel restores from disk must survive here, or a reloaded session is discontinuous. */
export function serializeForStorage(m: PanelMessage): PanelMessage {
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    attachments: m.attachments,
    tool_calls: m.tool_calls,
    trails: m.trails,
    error: m.error,
    hostNotes: m.hostNotes,
    agentContentLength: m.agentContentLength,
  };
}
