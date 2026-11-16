import type { ElicitationRequest, ElicitationResponse } from '../core/acp/protocol.js';

/** What the chat panel draws for an open question (the webview's ask card). */
export interface AskView {
  id: string;
  agent: string;
  message: string;
  mode?: string;
  url?: string;
  schema: ElicitationRequest['requestedSchema'] | null;
}

export interface AskAnswer {
  action?: string;
  content?: Record<string, unknown>;
}

/** Agents' questions (ACP form elicitation) waiting for an answer in the chat panel; shared by both hosts. */
export class AskQueue {
  private readonly open = new Map<string, AskView & { settle: (r: ElicitationResponse) => void }>();
  private seq = 0;

  constructor(private readonly changed: () => void) {}

  ask(agent: string, req: ElicitationRequest, gone?: AbortSignal): Promise<ElicitationResponse> {
    const raw = req as ElicitationRequest & { mode?: string; url?: string };
    return new Promise((resolve) => {
      const id = `ask-${++this.seq}`;
      const settle = (r: ElicitationResponse): void => {
        if (!this.open.delete(id)) return;
        resolve(r);
        this.changed();
      };
      this.open.set(id, { id, agent, message: req.message || '', mode: raw.mode, url: raw.url, schema: req.requestedSchema ?? null, settle });
      gone?.addEventListener('abort', () => settle({ action: 'cancel' }), { once: true });
      this.changed();
    });
  }

  answer(id: string | undefined, a: AskAnswer | undefined): void {
    const q = id ? this.open.get(id) : undefined;
    if (!q) return;
    q.settle(a?.action === 'accept' ? { action: 'accept', content: a.content ?? {} } : { action: a?.action === 'cancel' ? 'cancel' : 'decline' });
  }

  list(): AskView[] {
    return [...this.open.values()].map(({ settle: _s, ...v }) => v);
  }
}
