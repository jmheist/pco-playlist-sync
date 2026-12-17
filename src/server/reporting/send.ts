import type { ReportV1 } from '../../shared/report.js';

/** The global fetch, for the usage report (this module is allow-listed for outbound HTTP). */
export const reportFetch: typeof fetch = (input, init) => fetch(input, init);

/** POSTs the report to `<url>/v1/report`. True only on a 2xx answer; never throws. */
export async function sendReport(url: string, body: ReportV1, fetchImpl: typeof fetch = reportFetch): Promise<boolean> {
  try {
    const res = await fetchImpl(`${url}/v1/report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'pco-playlist-sync-report' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    return res.status >= 200 && res.status < 300;
  } catch {
    return false;
  }
}
