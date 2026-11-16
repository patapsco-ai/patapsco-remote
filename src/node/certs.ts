import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as tls from 'node:tls';

export interface PresentedCert {
  subject: string;
  issuer: string;
  fingerprint256: string;
  validTo: string;
  pem: string;
}

/** What a server shows on connect, and whether this machine already trusts it. */
export interface Presented {
  host: string;
  trusted: boolean;
  /** Why it is not trusted (OpenSSL's code, e.g. SELF_SIGNED_CERT_IN_CHAIN). */
  reason?: string;
  /** Leaf first. */
  chain: PresentedCert[];
}

function name(n: tls.Certificate | undefined, alt?: string): string {
  return (n?.CN || alt?.split(',')[0]?.replace(/^\s*DNS:/, '') || n?.O || '').toString();
}

function pem(raw: Buffer): string {
  return `-----BEGIN CERTIFICATE-----\n${raw.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;
}

/** Connects once without verifying, to show the person what they would be trusting. */
export function inspectCertificate(serverUrl: string, timeoutMs = 10_000): Promise<Presented> {
  const url = new URL(serverUrl);
  const host = url.hostname;
  const port = Number(url.port || 443);
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, servername: host, rejectUnauthorized: false }, () => {
      const chain: PresentedCert[] = [];
      const seen = new Set<string>();
      let cert: tls.DetailedPeerCertificate | undefined = socket.getPeerCertificate(true);
      while (cert && cert.raw && !seen.has(cert.fingerprint256)) {
        seen.add(cert.fingerprint256);
        chain.push({ subject: name(cert.subject, cert.subjectaltname), issuer: name(cert.issuer), fingerprint256: cert.fingerprint256, validTo: cert.valid_to, pem: pem(cert.raw) });
        cert = cert.issuerCertificate;
      }
      const reason = socket.authorizationError ? String(socket.authorizationError) : undefined;
      resolve({ host: url.host, trusted: socket.authorized, reason, chain });
      socket.end();
    });
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error(`${url.host} did not answer in time`)));
    socket.on('error', reject);
  });
}

/** Keeps what the person chose to trust: every certificate the server presented, the server's CA from now on. */
export async function saveTrusted(presented: Presented, dir: string): Promise<string> {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${presented.host.replace(/[^A-Za-z0-9.-]/g, '_')}.pem`);
  await fs.writeFile(file, presented.chain.map((c) => c.pem).join(''), { mode: 0o600 });
  return file;
}
