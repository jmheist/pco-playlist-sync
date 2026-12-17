import type { ErrorKind } from '../../shared/report.js';
import { PcoAuthError, PcoHttpError, PcoRateLimitError, PcoVersionUnsupportedError } from '../pco/http.js';
import { SpotifyAccountMismatchError, SpotifyAuthBrokenError, SpotifyUnavailableError } from '../spotify/auth.js';
import { SpotifyApiError } from '../spotify/client.js';
import { PlaylistMissingError } from './apply.js';

const NETWORK_MESSAGE = /fetch failed|network|ECONN|ENOTFOUND|ETIMEDOUT/i;

/** Buckets a sync failure into a coarse, text-free category. Subclass checks come before PcoHttpError. */
export function errorKind(e: unknown): ErrorKind {
  if (e instanceof PcoAuthError) return 'pco_auth';
  // Matched by name: importing the class from services.ts would pull the whole service graph into the sync code.
  if (e instanceof Error && e.name === 'PcoNotConnectedError') return 'pco_auth';
  if (e instanceof PcoRateLimitError) return 'pco_rate_limit';
  if (e instanceof PcoVersionUnsupportedError) return 'pco_version';
  if (e instanceof PcoHttpError) return e.status === 0 ? 'network' : e.status >= 500 ? 'pco_unavailable' : 'other';
  if (e instanceof SpotifyAuthBrokenError) return 'spotify_auth';
  if (e instanceof SpotifyAccountMismatchError) return 'spotify_account_mismatch';
  if (e instanceof SpotifyUnavailableError) {
    if (e.retryAfterMs !== undefined) return 'spotify_rate_limit';
    return e.cause !== undefined ? 'network' : 'spotify_unavailable';
  }
  if (e instanceof SpotifyApiError) {
    if (e.status === 429) return 'spotify_rate_limit';
    return e.status >= 500 ? 'spotify_unavailable' : 'other';
  }
  if (e instanceof PlaylistMissingError) return 'playlist_missing';
  if (e instanceof TypeError && NETWORK_MESSAGE.test(e.message)) return 'network';
  return 'other';
}
