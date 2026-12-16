import type { ReportV1 } from './validate.js';

export interface StoredReport { receivedAt: number; installId: string; appVersion: string; body: ReportV1 }

export interface InstallSummary { installId: string; firstSeen: number; lastSeen: number }

export interface Store {
  /** Stores the report unless this install already has one received after `notAfter`. One atomic step. True if stored. */
  addIfNoneSince(r: StoredReport, notAfter: number): Promise<boolean>;
  /** One row per install, over everything still stored (the 400-day retention window). */
  installsSummary(): Promise<InstallSummary[]>;
  since(ms: number): Promise<StoredReport[]>;
  deleteBefore(ms: number): Promise<number>;
}

export class MemoryStore implements Store {
  rows: StoredReport[] = [];
  // No await between the check and the push, so this is atomic like the D1 single statement.
  async addIfNoneSince(r: StoredReport, notAfter: number) {
    if (this.rows.some((x) => x.installId === r.installId && x.receivedAt > notAfter)) return false;
    this.rows.push(r);
    return true;
  }
  async installsSummary() {
    const m = new Map<string, InstallSummary>();
    for (const r of this.rows) {
      const e = m.get(r.installId);
      if (!e) m.set(r.installId, { installId: r.installId, firstSeen: r.receivedAt, lastSeen: r.receivedAt });
      else { e.firstSeen = Math.min(e.firstSeen, r.receivedAt); e.lastSeen = Math.max(e.lastSeen, r.receivedAt); }
    }
    return [...m.values()];
  }
  async since(ms: number) { return this.rows.filter((r) => r.receivedAt >= ms); }
  async deleteBefore(ms: number) {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => r.receivedAt >= ms);
    return before - this.rows.length;
  }
}

interface Row { received_at: number; install_id: string; app_version: string; body: string }

export class D1Store implements Store {
  constructor(private db: D1Database) {}

  async addIfNoneSince(r: StoredReport, notAfter: number) {
    // Check and insert in one statement, so concurrent requests cannot both pass the check.
    const res = await this.db
      .prepare(
        `INSERT INTO reports (received_at, install_id, app_version, body)
         SELECT ?1, ?2, ?3, ?4
         WHERE NOT EXISTS (SELECT 1 FROM reports WHERE install_id = ?2 AND received_at > ?5)`,
      )
      .bind(r.receivedAt, r.installId, r.appVersion, JSON.stringify(r.body), notAfter)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async installsSummary() {
    const { results } = await this.db
      .prepare('SELECT install_id, MIN(received_at) AS first_seen, MAX(received_at) AS last_seen FROM reports GROUP BY install_id')
      .all<{ install_id: string; first_seen: number; last_seen: number }>();
    return results.map((x) => ({ installId: x.install_id, firstSeen: x.first_seen, lastSeen: x.last_seen }));
  }

  async since(ms: number) {
    const { results } = await this.db
      .prepare('SELECT received_at, install_id, app_version, body FROM reports WHERE received_at >= ? ORDER BY received_at')
      .bind(ms)
      .all<Row>();
    return results.map((x) => ({
      receivedAt: x.received_at, installId: x.install_id, appVersion: x.app_version, body: JSON.parse(x.body) as ReportV1,
    }));
  }

  async deleteBefore(ms: number) {
    const res = await this.db.prepare('DELETE FROM reports WHERE received_at < ?').bind(ms).run();
    return res.meta.changes ?? 0;
  }
}
