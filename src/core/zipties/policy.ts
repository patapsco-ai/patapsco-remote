export interface PolicyNote {
  outcome?: string;
  summary?: string;
  rule?: string | null;
  by?: string;
  by_zip_ties?: boolean;
  no_one?: boolean;
}

const cap = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s);

export function policyLine(p: PolicyNote = {}): string {
  const what = p.summary || 'a request';
  const rule = String(p.rule || '').replace(/^rule:/, '');
  const r = rule ? ` — ${rule}` : '';
  const who = !p.by || p.by === 'you' ? 'You' : cap(p.by);
  switch (p.outcome) {
    case 'denied': return `zip-ties stopped ${what}${r}${p.no_one ? ' · needed your permission, but nobody could be asked' : ''}`;
    case 'asked': return p.by_zip_ties ? `zip-ties is asking you about ${what}${r}` : `${cap(what)} needs your permission${r}. The agent will ask you.`;
    case 'allowed': return p.by === 'timeout' ? `${cap(what)} was allowed (nobody answered in time)` : `${who} allowed ${what}`;
    case 'declined': return p.by === 'timeout' ? `${cap(what)} was not allowed: nobody answered in time` : `${who} declined ${what}`;
    case 'granted': return `${cap(what)} went through with your permission`;
    case 'held': return `${cap(what)} is waiting for an administrator${r}`;
    case 'ended': return `zip-ties ended this session${r}`;
    default: return `traffic policy: ${p.outcome || 'note'} · ${what}${r}`;
  }
}
