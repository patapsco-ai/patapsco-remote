// The host sends only what changed (src/core/chat/wire.ts); this rebuilds a message from the copy the panel holds.
(function (root) {
  function mergeWire(prev, m) {
    const out = Object.assign({}, m);
    if (m._contentFrom !== undefined) {
      if (!prev || (prev.content || '').length !== m._contentFrom) return null;
      out.content = prev.content + m.content;
      delete out._contentFrom;
    }
    if (m.tool_calls) {
      const was = (prev && prev.tool_calls) || [];
      const kept = m._toolsKept || 0;
      if (was.length < kept) return null;
      const had = new Map(was.map((c) => [c.id, c]));
      out.tool_calls = was.slice(0, kept);
      delete out._toolsKept;
      for (const c of m.tool_calls) {
        const h = c._keep ? had.get(c.id) : c;
        if (!h) return null;
        out.tool_calls.push(h);
      }
    }
    if (m.thoughts) {
      const was = (prev && prev.thoughts) || [];
      const kept = m._thoughtsKept || 0;
      if (was.length < kept) return null;
      const had = new Map(was.map((t) => [t.order, t]));
      out.thoughts = was.slice(0, kept);
      delete out._thoughtsKept;
      for (const t of m.thoughts) {
        const h = had.get(t.order);
        if (t._keep) { if (!h) return null; out.thoughts.push(h); continue; }
        if (t._from === undefined) { out.thoughts.push(t); continue; }
        if (!h || h.text.length !== t._from) return null;
        const joined = Object.assign({}, t, { text: h.text + t.text });
        delete joined._from;
        out.thoughts.push(joined);
      }
    }
    return out;
  }
  function withoutHeld(m) {
    return Object.assign({}, m, {
      content: m._contentFrom !== undefined ? '' : m.content,
      tool_calls: m._toolsKept ? [] : (m.tool_calls || []).filter((c) => !c._keep),
      thoughts: m._thoughtsKept ? [] : (m.thoughts || []).filter((t) => !t._keep && t._from === undefined),
    });
  }
  root.ztChatWire = { mergeWire, withoutHeld };
})(typeof window !== 'undefined' ? window : globalThis);
