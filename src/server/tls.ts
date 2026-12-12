import { X509Certificate } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { generate } from 'selfsigned';
import type { Config } from './config.js';

export interface TlsFiles {
  key: string;
  cert: string;
}

const DAY_MS = 24 * 3_600_000;
/** Apple platforms reject TLS server certificates valid for longer than 825 days. */
const VALID_DAYS = 825;
/** Regenerate a self-signed certificate this close to expiry. */
const RENEW_BEFORE_DAYS = 30;

export const tlsPaths = (dataDir: string) => {
  const dir = join(dataDir, 'tls');
  return { dir, cert: join(dir, 'cert.pem'), key: join(dir, 'key.pem') };
};

/** Non-internal IPv4/IPv6 addresses of this machine (link-local IPv6 left out), plus loopback. */
export function lanIps(): string[] {
  const ips = new Set(['127.0.0.1', '::1']);
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.internal || (a.family === 'IPv6' && a.address.toLowerCase().startsWith('fe80'))) continue;
      ips.add(a.address);
    }
  }
  return [...ips];
}

/** True when the existing certificate can be reused: not near expiry and it names PUBLIC_HOSTNAME (if set). */
function reusable(certPem: string, hostname: string | null, now: Date): boolean {
  try {
    const c = new X509Certificate(certPem);
    if (new Date(c.validTo).getTime() - now.getTime() < RENEW_BEFORE_DAYS * DAY_MS) return false;
    return !hostname || (c.subjectAltName ?? '').split(/,\s*/).includes(`DNS:${hostname}`);
  } catch {
    return false;
  }
}

async function generateSelfSigned(hostname: string | null, now: Date): Promise<TlsFiles> {
  const dns = [...new Set(['localhost', ...(hostname ? [hostname] : [])])];
  const pems = await generate([{ name: 'commonName', value: hostname ?? 'pco-playlist-sync' }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    notBeforeDate: new Date(now.getTime() - DAY_MS),
    notAfterDate: new Date(now.getTime() + VALID_DAYS * DAY_MS),
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      {
        name: 'subjectAltName',
        altNames: [...dns.map((value) => ({ type: 2 as const, value })), ...lanIps().map((ip) => ({ type: 7 as const, ip }))],
      },
    ],
  });
  return { key: pems.private, cert: pems.cert };
}

/**
 * TLS material for the configured TLS_MODE (null for off).
 * - selfsigned: generated once into <dataDir>/tls (SAN: PUBLIC_HOSTNAME, localhost and the LAN IPs at generation
 *   time) and reused on restart; regenerated only when it is about to expire or PUBLIC_HOSTNAME changed.
 * - files: <dataDir>/tls/cert.pem and key.pem, supplied by the admin.
 */
export async function loadTls(config: Config, now: Date = new Date()): Promise<TlsFiles | null> {
  if (config.tlsMode === 'off') return null;
  const p = tlsPaths(config.dataDir);
  if (config.tlsMode === 'files') {
    const missing = [p.cert, p.key].filter((f) => !existsSync(f));
    if (missing.length) {
      throw new Error(
        `TLS_MODE=files needs ${p.cert} and ${p.key} (PEM); missing: ${missing.join(', ')}. ` +
          'Add them, or use TLS_MODE=selfsigned or TLS_MODE=off.',
      );
    }
    return { cert: readFileSync(p.cert, 'utf8'), key: readFileSync(p.key, 'utf8') };
  }
  if (existsSync(p.cert) && existsSync(p.key)) {
    const cert = readFileSync(p.cert, 'utf8');
    if (reusable(cert, config.publicHostname, now)) return { cert, key: readFileSync(p.key, 'utf8') };
  }
  const files = await generateSelfSigned(config.publicHostname, now);
  mkdirSync(p.dir, { recursive: true });
  writeFileSync(p.key, files.key, { mode: 0o600 });
  chmodSync(p.key, 0o600);
  writeFileSync(p.cert, files.cert);
  return files;
}
