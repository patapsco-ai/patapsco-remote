import { describe, expect, it } from 'vitest';
import {
  CredentialStore,
  parseCredentialLine,
  parseCredentials,
  toHost,
  type Credential,
  type SecretBackend,
} from './store.js';

function memory(seed?: Credential[]): SecretBackend {
  const cells = new Map<string, string>();
  if (seed) cells.set('patapsco-remote-credentials', JSON.stringify(seed));
  return {
    get: (k) => Promise.resolve(cells.get(k)),
    set: (k, v) => { cells.set(k, v); return Promise.resolve(); },
  };
}

const cred = (over: Partial<Credential> = {}): Credential =>
  ({ id: 'tok_1', token: 'pat_1', server: 'a.test', scheme: 'https', ...over });

describe('parseCredentialLine', () => {
  it('parses the platform copy-paste form', () => {
    expect(parseCredentialLine('https://tok_GU4PbFb1KwmdCd1r:pat_xxx@platform.example.test')).toEqual({
      id: 'tok_GU4PbFb1KwmdCd1r', token: 'pat_xxx', server: 'platform.example.test', scheme: 'https',
    });
  });

  it('keeps a port on the host', () => {
    expect(parseCredentialLine('http://id:tok@localhost:8081')?.server).toBe('localhost:8081');
  });

  it('records the scheme', () => {
    expect(parseCredentialLine('http://id:tok@h.test')?.scheme).toBe('http');
  });

  it('ignores a trailing path', () => {
    expect(parseCredentialLine('https://id:tok@h.test/api/v1?x=1')?.server).toBe('h.test');
  });

  it('percent-decodes both halves of the userinfo', () => {
    expect(parseCredentialLine('https://a%40b:p%3Ass@h.test')).toMatchObject({ id: 'a@b', token: 'p:ss' });
  });

  it('keeps a token that itself contains a colon', () => {
    expect(parseCredentialLine('https://id:pat:with:colons@h.test')?.token).toBe('pat:with:colons');
  });

  it('rejects lines that are not credential URLs', () => {
    for (const bad of ['', 'not a url', 'ftp://id:tok@h.test', 'https://h.test', 'https://:tok@h.test', 'https://id:@h.test']) {
      expect(parseCredentialLine(bad), bad).toBeNull();
    }
  });
});

describe('parseCredentialLine flags', () => {
  it('reads a bare insecure flag', () => {
    expect(parseCredentialLine('https://a:1@h.test insecure')).toMatchObject({ server: 'h.test', insecure: true });
  });

  it('reads insecure=true and insecure=false', () => {
    expect(parseCredentialLine('https://a:1@h.test insecure=true')?.insecure).toBe(true);
    expect(parseCredentialLine('https://a:1@h.test insecure=false')?.insecure).toBe(false);
  });

  it('leaves insecure unasserted when no flag is given', () => {
    expect(parseCredentialLine('https://a:1@h.test')?.insecure).toBeUndefined();
  });

  it('reads a CA path under each accepted spelling', () => {
    for (const flag of ['ca=/x/ca.pem', 'cacert=/x/ca.pem', 'ca_cert_path=/x/ca.pem']) {
      expect(parseCredentialLine(`https://a:1@h.test ${flag}`)?.caCertPath, flag).toBe('/x/ca.pem');
    }
  });

  it('takes both flags in either order', () => {
    expect(parseCredentialLine('https://a:1@h.test ca=/x/ca.pem insecure')).toMatchObject({
      insecure: true, caCertPath: '/x/ca.pem',
    });
    expect(parseCredentialLine('https://a:1@h.test insecure ca=/x/ca.pem')).toMatchObject({
      insecure: true, caCertPath: '/x/ca.pem',
    });
  });

  it('tolerates tabs and runs of spaces', () => {
    expect(parseCredentialLine('https://a:1@h.test\t \t insecure')?.insecure).toBe(true);
  });

  it('reports an unknown flag but keeps the credential', () => {
    const seen: string[] = [];
    const cred = parseCredentialLine('https://a:1@h.test wat=1', (f) => seen.push(f));
    expect(cred).toMatchObject({ server: 'h.test' });
    expect(seen).toEqual(['wat=1']);
  });

  it('reports a CA flag with no path', () => {
    const seen: string[] = [];
    expect(parseCredentialLine('https://a:1@h.test ca=', (f) => seen.push(f))?.caCertPath).toBeUndefined();
    expect(seen).toEqual(['ca=']);
  });

  it('still rejects a line whose URL half is not a credential URL', () => {
    expect(parseCredentialLine('https://h.test insecure')).toBeNull();
  });
});

describe('parseCredentials', () => {
  it('skips comments and blank lines', () => {
    const creds = parseCredentials([
      '# my platforms',
      '',
      'https://a:1@one.test',
      '   ',
      'https://b:2@two.test',
      'garbage',
    ].join('\n'));
    expect(creds.map((c) => c.server)).toEqual(['one.test', 'two.test']);
  });
});

describe('parseCredentials reporting', () => {
  it('names the line it could not parse', () => {
    const errs: Array<[number, string]> = [];
    parseCredentials('# c\n\nhttps://a:1@ok.test\nrubbish\n', (n, d) => errs.push([n, d]));
    expect(errs).toEqual([[4, 'not a credential URL (expected https://<id>:<token>@<host>)']]);
  });

  it('names the line an unknown option was on', () => {
    const errs: Array<[number, string]> = [];
    parseCredentials('https://a:1@ok.test nope', (n, d) => errs.push([n, d]));
    expect(errs).toEqual([[1, 'unrecognised option "nope"']]);
  });
});

describe('CredentialStore.seed', () => {
  it('adds what is new', async () => {
    const s = new CredentialStore(memory());
    expect(await s.seed('https://a:1@h.test')).toEqual({ added: 1, updated: 0, parsed: 1 });
    expect(await s.getAll()).toHaveLength(1);
  });

  it('adds nothing on a second pass over the same file', async () => {
    const s = new CredentialStore(memory());
    await s.seed('https://a:1@h.test');
    expect(await s.seed('https://a:1@h.test')).toMatchObject({ added: 0, updated: 0 });
  });

  it('updates the TLS setting of a credential it already added', async () => {
    const s = new CredentialStore(memory());
    await s.seed('https://a:1@h.test');
    expect(await s.seed('https://a:1@h.test insecure')).toMatchObject({ added: 0, updated: 1 });
    expect(await s.isInsecure('h.test')).toBe(true);
  });

  it('applies a declared flag to every credential of the host', async () => {
    const s = new CredentialStore(memory([
      cred({ id: 'a', server: 'h.test' }),
      cred({ id: 'b', server: 'h.test' }),
      cred({ id: 'c', server: 'other.test' }),
    ]));
    await s.seed('https://a:1@h.test insecure');
    expect((await s.getAll()).map((c) => c.insecure)).toEqual([true, true, undefined]);
  });

  it('leaves a host alone when the line asserts no flag', async () => {
    const s = new CredentialStore(memory([cred({ server: 'h.test', insecure: true })]));
    expect(await s.seed('https://a:1@h.test')).toMatchObject({ updated: 0 });
    expect(await s.isInsecure('h.test')).toBe(true);
  });

  it('sets a CA path from the file', async () => {
    const s = new CredentialStore(memory());
    await s.seed('https://a:1@h.test ca=/x/ca.pem');
    expect(await s.caCertPath('h.test')).toBe('/x/ca.pem');
  });

  it('reports how many lines it understood', async () => {
    const s = new CredentialStore(memory());
    expect(await s.seed('https://a:1@one.test\nrubbish\nhttps://b:2@two.test')).toMatchObject({ parsed: 2 });
  });

  it('does not write when nothing changed', async () => {
    const backend = memory([cred({ id: 'a', server: 'h.test' })]);
    let writes = 0;
    const counting: SecretBackend = { get: backend.get, set: (k, v) => { writes++; return backend.set(k, v); } };
    await new CredentialStore(counting).seed('https://a:pat_1@h.test');
    expect(writes).toBe(0);
  });
});

describe('toHost', () => {
  it('strips the scheme', () => {
    expect(toHost('https://h.test:9000/x')).toBe('h.test:9000');
  });
  it('passes a bare host through', () => {
    expect(toHost('h.test')).toBe('h.test');
  });
});

describe('CredentialStore', () => {
  it('reads back what it saved', async () => {
    const s = new CredentialStore(memory());
    await s.add(cred());
    expect(await s.getAll()).toEqual([cred()]);
  });

  it('returns nothing from an empty backend', async () => {
    expect(await new CredentialStore(memory()).getAll()).toEqual([]);
  });

  it('survives a corrupt payload', async () => {
    const backend = memory();
    await backend.set('patapsco-remote-credentials', '{not json');
    expect(await new CredentialStore(backend).getAll()).toEqual([]);
  });

  it('finds a credential by URL or bare host', async () => {
    const s = new CredentialStore(memory([cred({ server: 'h.test' })]));
    expect(await s.getForServer('https://h.test/api')).toBeDefined();
    expect(await s.getForHost('h.test')).toBeDefined();
    expect(await s.getForServer('https://other.test')).toBeUndefined();
  });

  it('lists one URL per distinct server', async () => {
    const s = new CredentialStore(memory([
      cred({ id: 'a', server: 'one.test' }),
      cred({ id: 'b', server: 'one.test' }),
      cred({ id: 'c', server: 'two.test', scheme: 'http' }),
    ]));
    expect(await s.serverUrls()).toEqual(['https://one.test', 'http://two.test']);
  });

  it('inherits the host TLS settings when adding a sibling', async () => {
    const s = new CredentialStore(memory([cred({ insecure: true, caCertPath: '/ca.pem' })]));
    await s.add(cred({ id: 'tok_2' }));
    expect((await s.getAll())[1]).toMatchObject({ insecure: true, caCertPath: '/ca.pem' });
  });

  it('does not inherit across different hosts', async () => {
    const s = new CredentialStore(memory([cred({ server: 'a.test', insecure: true })]));
    await s.add(cred({ server: 'b.test' }));
    expect((await s.getAll())[1].insecure).toBeUndefined();
  });

  it('imports URL lines and dedupes on server+id', async () => {
    const s = new CredentialStore(memory([cred({ id: 'dup', server: 'h.test' })]));
    const added = await s.import([
      'https://dup:tok@h.test',
      'https://fresh:tok@h.test',
      'https://dup:tok@other.test',
    ].join('\n'));
    expect(added).toBe(2);
    expect((await s.getAll()).map((c) => `${c.id}@${c.server}`)).toEqual([
      'dup@h.test', 'fresh@h.test', 'dup@other.test',
    ]);
  });

  it('does not write when an import adds nothing', async () => {
    const backend = memory([cred({ id: 'dup', server: 'h.test' })]);
    let writes = 0;
    const counting: SecretBackend = { get: backend.get, set: (k, v) => { writes++; return backend.set(k, v); } };
    await new CredentialStore(counting).import('https://dup:tok@h.test');
    expect(writes).toBe(0);
  });

  it('applies insecure to every credential of the host', async () => {
    const s = new CredentialStore(memory([
      cred({ id: 'a', server: 'h.test' }),
      cred({ id: 'b', server: 'h.test' }),
      cred({ id: 'c', server: 'other.test' }),
    ]));
    expect(await s.setInsecure('https://h.test', true)).toBe(true);
    const all = await s.getAll();
    expect(all.map((c) => c.insecure)).toEqual([true, true, undefined]);
    expect(await s.isInsecure('h.test')).toBe(true);
  });

  it('reports no change when insecure is already set', async () => {
    const s = new CredentialStore(memory([cred({ insecure: true })]));
    expect(await s.setInsecure('a.test', true)).toBe(false);
  });

  it('drops the key rather than storing false when clearing insecure', async () => {
    const backend = memory([cred({ insecure: true })]);
    const s = new CredentialStore(backend);
    await s.setInsecure('a.test', false);
    expect(await backend.get('patapsco-remote-credentials')).not.toContain('insecure');
  });

  it('sets and clears the CA path', async () => {
    const s = new CredentialStore(memory([cred()]));
    await s.setCaCertPath('a.test', ' /etc/ca.pem ');
    expect(await s.caCertPath('a.test')).toBe('/etc/ca.pem');
    await s.setCaCertPath('a.test', '');
    expect(await s.caCertPath('a.test')).toBeUndefined();
  });

  it('updates and deletes by index, ignoring out-of-range', async () => {
    const s = new CredentialStore(memory([cred({ id: 'a' }), cred({ id: 'b' })]));
    await s.update(1, cred({ id: 'b2' }));
    await s.update(9, cred({ id: 'nope' }));
    await s.delete(0);
    await s.delete(9);
    expect((await s.getAll()).map((c) => c.id)).toEqual(['b2']);
  });
});

describe('CredentialStore.seed scheme correction', () => {
  it('corrects the scheme of a credential already in the store', async () => {
    const s = new CredentialStore(memory([cred({ id: 'a', server: '127.0.0.1:8080', scheme: 'https' })]));
    expect(await s.seed('http://a:pat_1@127.0.0.1:8080')).toMatchObject({ added: 0, updated: 1 });
    expect((await s.getAll())[0].scheme).toBe('http');
    expect(await s.serverUrls()).toEqual(['http://127.0.0.1:8080']);
  });

  it('leaves a matching scheme alone', async () => {
    const s = new CredentialStore(memory([cred({ id: 'a', server: 'h.test', scheme: 'https' })]));
    expect(await s.seed('https://a:pat_1@h.test')).toMatchObject({ updated: 0 });
  });

  it('only corrects the credential whose id the line names', async () => {
    const s = new CredentialStore(memory([
      cred({ id: 'a', server: 'h.test', scheme: 'https' }),
      cred({ id: 'b', server: 'h.test', scheme: 'https' }),
    ]));
    await s.seed('http://a:pat_1@h.test');
    expect((await s.getAll()).map((c) => c.scheme)).toEqual(['http', 'https']);
  });
});

describe('parseCredentialLine comments', () => {
  it('strips a trailing comment', () => {
    expect(parseCredentialLine('https://a:1@h.test  # prod, real cert')).toMatchObject({ server: 'h.test' });
  });

  it('strips a comment that follows flags, keeping the flags', () => {
    expect(parseCredentialLine('http://a:1@h.test insecure  # lab box'))
      .toMatchObject({ server: 'h.test', scheme: 'http', insecure: true });
  });

  it('does not report the comment words as unknown flags', () => {
    const seen: string[] = [];
    parseCredentialLine('http://a:1@h.test  # local aictl: plain http', (f) => seen.push(f));
    expect(seen).toEqual([]);
  });

  it('keeps a # that is part of the token', () => {
    expect(parseCredentialLine('https://a:pat#with#hash@h.test')?.token).toBe('pat#with#hash');
  });
});

describe('parseCredentialLine userinfo edge cases', () => {
  it('keeps a token containing / ? and #', () => {
    expect(parseCredentialLine('https://a:pa/th?q#h@h.test')?.token).toBe('pa/th?q#h');
    expect(parseCredentialLine('https://a:pa/th?q#h@h.test')?.server).toBe('h.test');
  });

  it('still strips a real path after the host', () => {
    expect(parseCredentialLine('https://a:1@h.test/api/v1?x=1#frag')?.server).toBe('h.test');
  });

  it('takes the last @ so an @ in the token is not a host boundary', () => {
    expect(parseCredentialLine('https://a:p@ss@h.test')).toMatchObject({ token: 'p@ss', server: 'h.test' });
  });
})

describe('CredentialStore.seed token rotation', () => {
  it('applies a new token for a host+id already present', async () => {
    const s = new CredentialStore(memory([cred({ id: 'tok_1', token: 'pat_OLD', server: 'h.test' })]));
    expect(await s.seed('https://tok_1:pat_NEW@h.test')).toMatchObject({ added: 0, updated: 1 });
    expect((await s.getAll())[0].token).toBe('pat_NEW');
  });

  it('does not touch a token the file restates unchanged', async () => {
    const s = new CredentialStore(memory([cred({ id: 'tok_1', token: 'pat_1', server: 'h.test' })]));
    expect(await s.seed('https://tok_1:pat_1@h.test')).toMatchObject({ updated: 0 });
  });

  it('rotates without disturbing another credential on the same host', async () => {
    const s = new CredentialStore(memory([
      cred({ id: 'a', token: 'old_a', server: 'h.test' }),
      cred({ id: 'b', token: 'keep_b', server: 'h.test' }),
    ]));
    await s.seed('https://a:new_a@h.test');
    expect((await s.getAll()).map((c) => c.token)).toEqual(['new_a', 'keep_b']);
  });

  it('rotates and corrects the scheme in one pass', async () => {
    const s = new CredentialStore(memory([cred({ id: 'a', token: 'old', server: '127.0.0.1:8080', scheme: 'https' })]));
    await s.seed('http://a:new@127.0.0.1:8080');
    expect((await s.getAll())[0]).toMatchObject({ token: 'new', scheme: 'http' });
  });
});

describe('remembered agent', () => {
  it('forgets it on every credential for the host, and only that host', async () => {
    const store = new CredentialStore(memory([
      cred({ id: 'a', server: 'p.test', agent: 'dep_x' }),
      cred({ id: 'b', server: 'p.test', agent: 'dep_x' }),
      cred({ id: 'c', server: 'q.test', agent: 'dep_y' }),
    ]));
    expect(await store.forgetAgent('p.test')).toBe(true);
    expect((await store.getAll()).map((c) => c.agent)).toEqual([undefined, undefined, 'dep_y']);
    expect(await store.forgetAgent('p.test')).toBe(false);
  });
});

describe('zip-ties path', () => {
  it('reads zipties=<path|off> and normalises it', () => {
    expect(parseCredentialLine('https://me:tok@p.test zipties=/zip-ties/')?.ztPath).toBe('/zip-ties');
    expect(parseCredentialLine('https://me:tok@p.test zipties=off')?.ztPath).toBe('off');
    expect(parseCredentialLine('https://me:tok@p.test')?.ztPath).toBeUndefined();
    const bad: string[] = [];
    expect(parseCredentialLine('https://me:tok@p.test zipties=zt', (f) => bad.push(f))?.ztPath).toBeUndefined();
    expect(bad).toEqual(['zipties=zt']);
  });

  it('takes a path prefix from the URL, and lets the flag override it', () => {
    expect(parseCredentialLine('https://me:to/k@zt.test/zt/')?.ztPath).toBe('/zt');
    expect(parseCredentialLine('https://me:tok@zt.test/zt zipties=/other')?.ztPath).toBe('/other');
  });

  it('is a property of the host: seeded onto every credential, inherited, set and cleared', async () => {
    const store = new CredentialStore(memory([cred({ id: 'a', server: 'p.test' })]));
    await store.seed('https://b:tok@p.test zipties=/zt');
    expect((await store.getAll()).map((c) => c.ztPath)).toEqual(['/zt', '/zt']);
    await store.add(cred({ id: 'c', server: 'p.test' }));
    expect(await store.ztPath('https://p.test')).toBe('/zt');
    expect((await store.getAll())[2].ztPath).toBe('/zt');
    await store.setZtPath('p.test', '');
    expect((await store.getAll()).map((c) => c.ztPath)).toEqual([undefined, undefined, undefined]);
  });
});
