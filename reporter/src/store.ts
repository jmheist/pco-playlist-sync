import type { ReportV1 } from './validate.js';

export interface StoredReport { receivedAt: number; installId: string; appVersion: string; body: ReportV1 }

export interface Store {
  lastReceivedAt(installId: string): Promise<number | null>;
  add(r: StoredReport): Promise<void>;
  since(ms: number): Promise<StoredReport[]>;
  deleteBefore(ms: number): Promise<number>;
}

export class MemoryStore implements Store {
  rows: StoredReport[] = [];
  async lastReceivedAt(installId: string) {
    const times = this.rows.filter((r) => r.installId === installId).map((r) => r.receivedAt);
    return times.length ? Math.max(...times) : null;
  }
  async add(r: StoredReport) { this.rows.push(r); }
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

  async lastReceivedAt(installId: string) {
    const row = await this.db
      .prepare('SELECT MAX(received_at) AS t FROM reports WHERE install_id = ?')
      .bind(installId)
      .first<{ t: number | null }>();
    return row?.t ?? null;
  }

  async add(r: StoredReport) {
    await this.db
      .prepare('INSERT INTO reports (received_at, install_id, app_version, body) VALUES (?, ?, ?, ?)')
      .bind(r.receivedAt, r.installId, r.appVersion, JSON.stringify(r.body))
      .run();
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
