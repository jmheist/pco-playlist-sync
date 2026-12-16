import { describe, expect, it } from 'vitest';
import { errorKind } from '../../../src/server/sync/errorKind.js';
import { PcoAuthError, PcoHttpError, PcoRateLimitError, PcoVersionUnsupportedError } from '../../../src/server/pco/http.js';
import { PcoNotConnectedError } from '../../../src/server/services.js';
import { SpotifyAccountMismatchError, SpotifyAuthBrokenError, SpotifyUnavailableError } from '../../../src/server/spotify/auth.js';
import { SpotifyApiError } from '../../../src/server/spotify/client.js';
import { PlaylistMissingError } from '../../../src/server/sync/apply.js';

describe('errorKind', () => {
  it.each([
    ['PcoAuthError', new PcoAuthError(401, '/x'), 'pco_auth'],
    ['PcoNotConnectedError', new PcoNotConnectedError(), 'pco_auth'],
    ['PcoRateLimitError', new PcoRateLimitError('/x'), 'pco_rate_limit'],
    ['PcoVersionUnsupportedError', new PcoVersionUnsupportedError('/x'), 'pco_version'],
    ['PcoHttpError 503', new PcoHttpError('m', 503), 'pco_unavailable'],
    ['PcoHttpError 404', new PcoHttpError('m', 404), 'other'],
    ['SpotifyAuthBrokenError', new SpotifyAuthBrokenError(), 'spotify_auth'],
    ['SpotifyAccountMismatchError', new SpotifyAccountMismatchError('n'), 'spotify_account_mismatch'],
    ['SpotifyUnavailableError', new SpotifyUnavailableError('m'), 'spotify_unavailable'],
    ['SpotifyApiError 502', new SpotifyApiError(502), 'spotify_unavailable'],
    ['SpotifyApiError 429', new SpotifyApiError(429), 'spotify_rate_limit'],
    ['SpotifyApiError 400', new SpotifyApiError(400), 'other'],
    ['PlaylistMissingError', new PlaylistMissingError('pl'), 'playlist_missing'],
    ['TypeError fetch failed', new TypeError('fetch failed'), 'network'],
    ['TypeError unrelated', new TypeError('x is not a function'), 'other'],
    ['Error', new Error('x'), 'other'],
    ['string', 'str', 'other'],
  ] as const)('%s -> %s', (_name, e, kind) => {
    expect(errorKind(e)).toBe(kind);
  });
});
