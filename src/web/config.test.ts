import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CredentialStore } from '../core/credentials/store.js';
import { FileSecretBackend, FileSettings, createWebContext, seedFromCredentialsFile } from './config.js';

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'patapsco-web-'));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
  delete process.env.PATAPSCO_CREDENTIALS_FILE;
});

describe('FileSettings', () => {
  it('returns defaults before anything is written', async () => {
    const s = await new FileSettings(root).all();
    expect(s).toMatchObject({
      defaultNamespace: '',
      chatAcpPermissionPolicy: 'allow_once', terminalReplayKiB: 32,
    });
  });

  it('persists a dotted key and reads it back from disk', async () => {
    await new FileSettings(root).set('chat.acpCwd', '/srv');
    expect((await new FileSettings(root).all()).chatAcpCwd).toBe('/srv');
  });

  it('maps the plain keys the config panel sends', async () => {
    const s = new FileSettings(root);
    await s.set('defaultNamespace', 'team-a');
    await s.set('defaultImage', 'ghcr.io/x:1');
    expect(await s.all()).toMatchObject({ defaultNamespace: 'team-a', defaultImage: 'ghcr.io/x:1' });
  });

  it('coerces numeric settings', async () => {
    const s = new FileSettings(root);
    await s.set('terminalScrollback', '5000');
    expect((await s.all()).terminalScrollback).toBe(5000);
  });

  it('falls back to the default for an unusable number', async () => {
    const s = new FileSettings(root);
    await s.set('terminalReplayKiB', 'not-a-number');
    expect((await s.all()).terminalReplayKiB).toBe(32);
  });

  it('ignores a key it does not own', async () => {
    const s = new FileSettings(root);
    await s.set('somethingElse', 'x');
    expect(await s.all()).not.toHaveProperty('somethingElse');
  });

  it('survives a corrupt settings file', async () => {
    await fs.writeFile(path.join(root, 'web-settings.json'), '{oops');
    expect((await new FileSettings(root).all()).chatAcpCwd).toBe('/workspace');
  });
});

describe('FileSecretBackend', () => {
  it('round-trips a value', async () => {
    const b = new FileSecretBackend(root);
    await b.set('k', 'v');
    expect(await b.get('k')).toBe('v');
  });

  it('reports nothing for a key it never stored', async () => {
    expect(await new FileSecretBackend(root).get('missing')).toBeUndefined();
  });

  it('writes the credentials file 0600 and its directory 0700', async () => {
    const b = new FileSecretBackend(path.join(root, 'nested'));
    await b.set('k', 'v');
    expect((await fs.stat(b.path)).mode & 0o777).toBe(0o600);
    expect((await fs.stat(path.dirname(b.path))).mode & 0o777).toBe(0o700);
  });

  it('leaves no temp file behind', async () => {
    const b = new FileSecretBackend(root);
    await b.set('k', 'v');
    await expect(fs.access(`${b.path}.tmp`)).rejects.toThrow();
  });

  it('keeps other keys when one is updated', async () => {
    const b = new FileSecretBackend(root);
    await b.set('a', '1');
    await b.set('b', '2');
    expect([await b.get('a'), await b.get('b')]).toEqual(['1', '2']);
  });
});

describe('seedFromCredentialsFile', () => {
  const store = (r: string): CredentialStore => new CredentialStore(new FileSecretBackend(r));

  it('reads the digest-style URL file at the config root', async () => {
    await fs.writeFile(path.join(root, 'credentials'),
      'https://tok_GU4PbFb1KwmdCd1r:pat_xxx@platform.example.test\n');
    const s = store(root);
    expect(await seedFromCredentialsFile(s, root)).toMatchObject({ added: 1 });
    expect(await s.getForHost('platform.example.test')).toMatchObject({
      id: 'tok_GU4PbFb1KwmdCd1r', token: 'pat_xxx', scheme: 'https',
    });
  });

  it('prefers $PATAPSCO_CREDENTIALS_FILE', async () => {
    const elsewhere = path.join(root, 'elsewhere');
    await fs.writeFile(elsewhere, 'https://env:tok@env.test\n');
    await fs.writeFile(path.join(root, 'credentials'), 'https://root:tok@root.test\n');
    process.env.PATAPSCO_CREDENTIALS_FILE = elsewhere;
    const s = store(root);
    await seedFromCredentialsFile(s, root);
    expect((await s.getAll()).map((c) => c.server)).toEqual(['env.test']);
  });

  it('is idempotent across restarts', async () => {
    await fs.writeFile(path.join(root, 'credentials'), 'https://a:b@h.test\n');
    const s = store(root);
    expect(await seedFromCredentialsFile(s, root)).toMatchObject({ added: 1, updated: 0 });
    expect(await seedFromCredentialsFile(s, root)).toMatchObject({ added: 0, updated: 0 });
    expect(await s.getAll()).toHaveLength(1);
  });

  it('merges alongside credentials the panel added', async () => {
    const s = store(root);
    await s.add({ id: 'panel', token: 't', server: 'panel.test', scheme: 'https' });
    await fs.writeFile(path.join(root, 'credentials'), 'https://file:t@file.test\n');
    await seedFromCredentialsFile(s, root);
    expect((await s.getAll()).map((c) => c.server)).toEqual(['panel.test', 'file.test']);
  });

  it('adds nothing when there is no file', async () => {
    expect(await seedFromCredentialsFile(store(root), root)).toMatchObject({ added: 0 });
  });

  it('adds nothing when the file holds no parseable URLs', async () => {
    await fs.writeFile(path.join(root, 'credentials'), '# just a comment\nnonsense\n');
    expect(await seedFromCredentialsFile(store(root), root)).toMatchObject({ added: 0 });
  });

  it('carries the per-server TLS decision off the line', async () => {
    await fs.writeFile(path.join(root, 'credentials'), [
      'https://a:1@selfsigned.test  insecure',
      'https://b:2@corp.test        ca=/etc/ssl/corp-ca.pem',
    ].join('\n'));
    const s = store(root);
    await seedFromCredentialsFile(s, root);
    expect(await s.isInsecure('selfsigned.test')).toBe(true);
    expect(await s.caCertPath('corp.test')).toBe('/etc/ssl/corp-ca.pem');
    expect(await s.isInsecure('corp.test')).toBe(false);
  });

  it('applies a flag added to a line that was already seeded', async () => {
    const file = path.join(root, 'credentials');
    const s = store(root);
    await fs.writeFile(file, 'https://a:1@h.test\n');
    await seedFromCredentialsFile(s, root);
    expect(await s.isInsecure('h.test')).toBe(false);

    await fs.writeFile(file, 'https://a:1@h.test insecure\n');
    expect(await seedFromCredentialsFile(s, root)).toMatchObject({ added: 0, updated: 1 });
    expect(await s.isInsecure('h.test')).toBe(true);
  });

  it('takes a flag removed from the line back off', async () => {
    const file = path.join(root, 'credentials');
    const s = store(root);
    await fs.writeFile(file, 'https://a:1@h.test insecure\n');
    await seedFromCredentialsFile(s, root);
    await fs.writeFile(file, 'https://a:1@h.test insecure=false\n');
    await seedFromCredentialsFile(s, root);
    expect(await s.isInsecure('h.test')).toBe(false);
  });
});

describe('createWebContext', () => {
  it('seeds and reports where credentials live', async () => {
    await fs.writeFile(path.join(root, 'credentials'), 'https://a:b@h.test\n');
    const ctx = await createWebContext(root);
    expect(ctx.credentialsPath).toBe(path.join(root, 'credentials.json'));
    expect(await ctx.credentials.serverUrls()).toEqual(['https://h.test']);
    expect((await ctx.settings.all()).chatAcpCwd).toBe('/workspace');
  });
});
