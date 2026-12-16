import { randomUUID } from 'node:crypto';
import type { Config } from '../../config.js';
import type { Voice } from '../../conversation/voice.js';
import { discussionVerified } from '../../core/compatibility.js';
import type { Store } from '../../store.js';

export class CompatibilityNotices {
  private observed?: { key: string; id: string | null };
  constructor(private store: Store) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS compatibility_notices(
      recipient TEXT PRIMARY KEY, version TEXT NOT NULL, notice TEXT, enabled INTEGER)`);
    // Before feature state was persisted, only 0.170.0 was enabled.
    if (
      !store.db
        .prepare('PRAGMA table_info(compatibility_notices)')
        .all()
        .some((c) => c.name === 'enabled')
    )
      store.db.exec('ALTER TABLE compatibility_notices ADD COLUMN enabled INTEGER');
    store.db.exec(
      "UPDATE compatibility_notices SET enabled=(version='0.170.0') WHERE enabled IS NULL",
    );
  }

  // Only an initialized connection supplies evidence. Reconnects and companion
  // restarts must not announce an unchanged limitation again.
  observe(config: Config, version: string | undefined, voice: Voice) {
    const { teamId, userId, dmChannel } = config;
    if (!teamId || !userId || !dmChannel?.startsWith('D')) return;
    const recipient = JSON.stringify([teamId, userId, dmChannel]);
    const release = version ?? 'unknown';
    const key = recipient + release;
    if (this.observed?.key === key) return this.observed.id;
    const db = this.store.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      const old = db
        .prepare('SELECT version,notice,enabled FROM compatibility_notices WHERE recipient=?')
        .get(recipient) as { version: string; enabled: number; notice: string | null } | undefined;
      let id = old?.notice ?? null;
      const enabled = discussionVerified(version);
      if (old?.version !== release || old.enabled !== Number(enabled)) {
        const pending =
          old?.notice && db.prepare('SELECT 1 FROM outbox WHERE id=? AND sent=0').get(old.notice);
        if (pending && old?.notice) this.store.discard(old.notice);

        const restored = old && !old.enabled && !pending;
        id = !enabled || restored ? 'compatibility:' + randomUUID() : null;
        if (id)
          this.store.post(
            id,
            dmChannel,
            '',
            voice.say(enabled ? 'discussionRestored' : 'discussionDisabled', {
              version: version ? ' ' + version : '',
            }),
          );
        db.prepare(
          'INSERT OR REPLACE INTO compatibility_notices(recipient,version,notice,enabled) VALUES(?,?,?,?)',
        ).run(recipient, release, id, Number(enabled));
      }
      db.exec('COMMIT');
      this.observed = { key, id };
      return id;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}
