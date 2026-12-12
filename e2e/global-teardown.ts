/** Last line of defence: the mock servers must not have seen a PCO write or an unsafe Spotify call in any test. */
export default async function globalTeardown(): Promise<void> {
  const res = await fetch('http://127.0.0.1:4101/__control/state');
  const state = (await res.json()) as { violations: string[] };
  if (state.violations.length) throw new Error(`Mock safety violations: ${state.violations.join('; ')}`);
}
