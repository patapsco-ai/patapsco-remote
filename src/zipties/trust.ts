import { inspectCertificate, saveTrusted, type Presented } from '../node/certs.js';

/** What the person is asked to trust: the certificate the server presented. */
export interface UntrustedView {
  host: string;
  reason?: string;
  subject: string;
  issuer: string;
  fingerprint: string;
  validTo: string;
}

function view(p: Presented): UntrustedView {
  const leaf = p.chain[0];
  return { host: p.host, reason: p.reason, subject: leaf?.subject ?? '', issuer: leaf?.issuer ?? '', fingerprint: leaf?.fingerprint256 ?? '', validTo: leaf?.validTo ?? '' };
}

/**
 * Before signing in: a server this machine does not trust is shown to the person first; once they choose to trust
 * it, what it presented is saved and becomes its CA, so verification stays on.
 */
export async function trustFor(
  serverUrl: string,
  existing: { insecure?: boolean; caCertPath?: string } | undefined,
  trust: boolean,
  dir: string,
): Promise<{ caCertPath?: string; untrusted?: UntrustedView }> {
  if (!serverUrl.startsWith('https:') || existing?.insecure || (existing?.caCertPath && !trust)) {
    return { caCertPath: existing?.caCertPath };
  }
  const seen = await inspectCertificate(serverUrl);
  if (seen.trusted) return {};
  if (!trust) return { untrusted: view(seen) };
  return { caCertPath: await saveTrusted(seen, dir) };
}

export async function inspectForTrust(serverUrl: string): Promise<UntrustedView & { trusted: boolean }> {
  const seen = await inspectCertificate(serverUrl);
  return { ...view(seen), trusted: seen.trusted };
}
