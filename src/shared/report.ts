/** Why a sync item failed, as a coarse category with no free text. Safe to include in anonymous usage reports. */
export const ERROR_KINDS = [
  'pco_auth',
  'pco_rate_limit',
  'pco_unavailable',
  'pco_version',
  'spotify_auth',
  'spotify_rate_limit',
  'spotify_unavailable',
  'spotify_account_mismatch',
  'playlist_missing',
  'network',
  'other',
] as const;

export type ErrorKind = (typeof ERROR_KINDS)[number];
