import { describe, expect, it } from 'vitest';
import { serializeForStorage } from './replay.js';
import type { PanelMessage } from './types.js';

describe('serializeForStorage', () => {
  const full: Required<Omit<PanelMessage, '_streaming'>> = {
    id: 'm1',
    role: 'assistant',
    content: 'narrate',
    attachments: [{ name: 'p.png', mime: 'image/png', bytes: 3, b64: 'AAA' }],
    tool_calls: [{ id: 'functions.f:0', name: 'f', arguments: '{}', sent: 'r', round: 2, at: 7, status: 'done', result: 'r', error: undefined }],
    trails: { t: { kind: 'tool_trail', label: 'T', entries: [{ id: '1', name: 'n', at: 0 }] } },
    error: true,
    hostNotes: [{ at: 3, length: 4 }],
    agentContentLength: 3,
  };

  it('covers every replayed field', () => {
    const out = serializeForStorage(full as PanelMessage);
    for (const key of Object.keys(full) as Array<keyof typeof full>) {
      expect(out[key], `serializeForStorage dropped "${key}"`).toEqual(full[key]);
    }
  });

  it('drops the in-flight marker', () => {
    expect(serializeForStorage({ ...(full as PanelMessage), _streaming: true })._streaming).toBeUndefined();
  });

});
