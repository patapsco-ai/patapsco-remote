export interface ThinkSegment {
  text: string;
  live: boolean;
}

export function parseThinking(raw: string): { content: string; segments: ThinkSegment[]; stillThinking: boolean } {
  if (!raw) return { content: '', segments: [], stillThinking: false };
  const OPENERS = ['<think>', '<thinking>'] as const;
  const CLOSERS: Record<string, string> = { '<think>': '</think>', '<thinking>': '</thinking>' };
  const ALL_CLOSERS = ['</think>', '</thinking>'] as const;
  const segments: ThinkSegment[] = [];
  let content = '';
  let cursor = 0;
  let stillThinking = false;

  while (cursor < raw.length) {
    let openIdx = -1;
    let openTag = '';
    for (const tag of OPENERS) {
      const i = raw.indexOf(tag, cursor);
      if (i !== -1 && (openIdx === -1 || i < openIdx)) { openIdx = i; openTag = tag; }
    }
    let closeIdx = -1;
    let closeTag = '';
    for (const tag of ALL_CLOSERS) {
      const i = raw.indexOf(tag, cursor);
      if (i !== -1 && (closeIdx === -1 || i < closeIdx)) { closeIdx = i; closeTag = tag; }
    }
    if (closeIdx !== -1 && (openIdx === -1 || closeIdx < openIdx)) {
      const inner = raw.slice(cursor, closeIdx).trim();
      if (inner) segments.push({ text: inner, live: false });
      cursor = closeIdx + closeTag.length;
      continue;
    }
    if (openIdx === -1) { content += raw.slice(cursor); break; }
    content += raw.slice(cursor, openIdx);
    const afterOpen = openIdx + openTag.length;
    const closer = CLOSERS[openTag];
    const end = raw.indexOf(closer, afterOpen);
    if (end === -1) {
      const trailing = raw.slice(afterOpen).trim();
      if (trailing) segments.push({ text: trailing, live: true });
      stillThinking = true;
      break;
    }
    const inner = raw.slice(afterOpen, end).trim();
    if (inner) segments.push({ text: inner, live: false });
    cursor = end + closer.length;
  }
  return { content: content.trim(), segments, stillThinking };
}

export function splitThinking(raw: string): { content: string; thinking: string } {
  const { content, segments } = parseThinking(raw);
  return { content, thinking: segments.map((s) => s.text).join('\n\n').trim() };
}

/** Callers MUST emit `flush()` at end-of-stream, or an open tag leaks into the next turn. */
export function makeReasoningWrapper(): ((delta: Record<string, unknown>) => string) & { flush: () => string } {
  let inside = false;
  const wrap = (delta: Record<string, unknown>): string => {
    const rc = typeof delta?.reasoning_content === 'string' ? delta.reasoning_content : '';
    const rr = typeof delta?.reasoning === 'string' ? delta.reasoning : '';
    const r = rc + rr;
    const c = typeof delta?.content === 'string' ? delta.content : '';
    if (!r && !c) return '';
    let out = '';
    if (r) {
      if (!inside) { out += '<think>'; inside = true; }
      out += r;
    }
    if (c) {
      if (inside) { out += '</think>'; inside = false; }
      out += c;
    }
    return out;
  };
  const fn = wrap as ((delta: Record<string, unknown>) => string) & { flush: () => string };
  fn.flush = (): string => {
    if (!inside) return '';
    inside = false;
    return '</think>';
  };
  return fn;
}
