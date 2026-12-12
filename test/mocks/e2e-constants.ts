/** Shared by the e2e mock server (test/mocks/server.ts) and the Playwright specs. */
export const MOCK_PORTS = { pco: 4101, spotifyApi: 4102, spotifyAccounts: 4103 } as const;

export const E2E = {
  serviceTypeId: '100',
  serviceTypeName: 'Sunday Morning',
  orgName: 'Riverside Example Church',
  planId: '5100',
  setlistName: 'Sunday Morning – Setlist',
  spotifyUserName: 'Example Worship',
  /** Songs in plan order. */
  songs: { clean: 'Joy to the World', ambiguous: 'Holy Spirit', explicitOnly: 'Dirty Anthem' },
} as const;
