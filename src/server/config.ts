import { DEFAULT_PCO_BASE_URL } from './pco/http.js';

export type TlsMode = 'off' | 'selfsigned' | 'files';

export interface Config {
  port: number;
  dataDir: string;
  publicUrl: string | null;
  logLevel: string;
  /** TLS_MODE: off (plain HTTP), selfsigned (generated once into <dataDir>/tls), files (<dataDir>/tls/cert.pem + key.pem). */
  tlsMode: TlsMode;
  /** PUBLIC_HOSTNAME: name put in the self-signed certificate (besides localhost and the LAN IPs). */
  publicHostname: string | null;
  /** TRUST_PROXY: take client IP, protocol and host from X-Forwarded-* (only behind your own reverse proxy). */
  trustProxy: boolean;
  /** Upstream base URLs (overridable for end-to-end tests against mock servers). */
  pcoBaseUrl: string;
  spotifyApiBaseUrl: string;
  spotifyAccountsBaseUrl: string;
  /** REPORTING_URL: where the daily usage report goes. Empty means never send. */
  reportingUrl: string;
  /** REPORTING=off (also 0, false, no): usage reporting is forced off and its switch is hidden. */
  reportingForcedOff: boolean;
}

/** Where usage reports go by default. Empty until the reporting service is deployed: empty means never send. */
export const DEFAULT_REPORTING_URL = 'https://pco-playlist-sync-reports.pco-playlist-sync-reporter.workers.dev';

export const DEFAULT_URLS = {
  pco: DEFAULT_PCO_BASE_URL,
  spotifyApi: 'https://api.spotify.com',
  spotifyAccounts: 'https://accounts.spotify.com',
} as const;

const TLS_MODES: readonly TlsMode[] = ['off', 'selfsigned', 'files'];

function parseBool(name: string, v: string | undefined): boolean {
  if (v === undefined || v === '') return false;
  if (/^(1|true|yes|on)$/i.test(v)) return true;
  if (/^(0|false|no|off)$/i.test(v)) return false;
  throw new Error(`Invalid ${name}: ${v} (use true or false)`);
}

function parseReportingOn(v: string | undefined): boolean {
  if (v === undefined || v === '') return true;
  if (/^(1|true|yes|on)$/i.test(v)) return true;
  if (/^(0|false|no|off)$/i.test(v)) return false;
  throw new Error(`Invalid REPORTING: ${v} (use off to turn it off, or leave it empty)`);
}

function parseUrl(name: string, v: string | undefined, def: string): string {
  if (!v) return def;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new Error(`Invalid ${name}: ${v}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`Invalid ${name}: ${v} (must be http or https)`);
  return v.replace(/\/+$/, '');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = env.PORT ? Number(env.PORT) : 8888;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT: ${env.PORT}`);
  }
  const tlsMode = (env.TLS_MODE || 'off').toLowerCase() as TlsMode;
  if (!TLS_MODES.includes(tlsMode)) throw new Error(`Invalid TLS_MODE: ${env.TLS_MODE} (use off, selfsigned or files)`);
  return {
    port,
    dataDir: env.DATA_DIR || '/data',
    publicUrl: env.PUBLIC_URL || null,
    logLevel: env.LOG_LEVEL || 'info',
    tlsMode,
    publicHostname: env.PUBLIC_HOSTNAME || null,
    trustProxy: parseBool('TRUST_PROXY', env.TRUST_PROXY),
    pcoBaseUrl: parseUrl('PCO_BASE_URL', env.PCO_BASE_URL, DEFAULT_URLS.pco),
    spotifyApiBaseUrl: parseUrl('SPOTIFY_API_BASE_URL', env.SPOTIFY_API_BASE_URL, DEFAULT_URLS.spotifyApi),
    spotifyAccountsBaseUrl: parseUrl('SPOTIFY_ACCOUNTS_BASE_URL', env.SPOTIFY_ACCOUNTS_BASE_URL, DEFAULT_URLS.spotifyAccounts),
    reportingUrl: parseUrl('REPORTING_URL', env.REPORTING_URL, DEFAULT_REPORTING_URL),
    // REPORTING=off means forced off; REPORTING=on (or unset) leaves it to the owner's setting.
    reportingForcedOff: !parseReportingOn(env.REPORTING),
  };
}
