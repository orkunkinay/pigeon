import type { DatabaseSync } from 'node:sqlite';
/** One local journal per paired workspace, scoped by channel/root and original main identity. */
export class Conversations {
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS conversation_events(id TEXT PRIMARY KEY,channel TEXT,root TEXT,session TEXT,source TEXT,text TEXT,state TEXT,ts TEXT,created INTEGER);
   CREATE INDEX IF NOT EXISTS conversation_scope ON conversation_events(channel,root,session,created);
   CREATE TABLE IF NOT EXISTS conversation_activity(channel TEXT,root TEXT,updated INTEGER,PRIMARY KEY(channel,root));
   CREATE TABLE IF NOT EXISTS conversation_sync(channel TEXT,root TEXT,session TEXT,updated INTEGER,PRIMARY KEY(channel,root));
   CREATE TABLE IF NOT EXISTS internal_sessions(id TEXT PRIMARY KEY,purpose TEXT,parent TEXT,created INTEGER);
   INSERT OR IGNORE INTO conversation_activity SELECT channel,root,COALESCE((SELECT MAX(created) FROM inbox WHERE inbox.channel=bindings.channel AND inbox.root=bindings.root),0) FROM bindings;`);
    if (
      !(db.prepare('PRAGMA table_info(conversation_sync)').all() as any[]).some(
        (c) => c.name === 'cursor',
      )
    )
      db.exec('ALTER TABLE conversation_sync ADD COLUMN cursor TEXT');
  }
  record(e: {
    id: string;
    channel: string;
    root: string;
    session?: string;
    source: string;
    text: string;
    state?: string;
    ts?: string;
    created?: number;
  }) {
    if (
      e.ts &&
      this.db
        .prepare(
          'SELECT 1 FROM conversation_events WHERE channel=? AND root=? AND session IS ? AND ts=?',
        )
        .get(e.channel, e.root, e.session ?? null, e.ts)
    )
      return;
    this.db
      .prepare('INSERT OR IGNORE INTO conversation_events VALUES(?,?,?,?,?,?,?,?,?)')
      .run(
        e.id,
        e.channel,
        e.root,
        e.session ?? null,
        e.source,
        e.text.slice(0, 12000),
        e.state || 'received',
        e.ts ?? null,
        e.created ?? Date.now(),
      );
    this.db
      .prepare(
        'DELETE FROM conversation_events WHERE channel=? AND root=? AND ts IS NOT root AND rowid NOT IN (SELECT rowid FROM conversation_events WHERE channel=? AND root=? ORDER BY created DESC,rowid DESC LIMIT 256)',
      )
      .run(e.channel, e.root, e.channel, e.root);
  }
  bind(channel: string, root: string, session: string, at = Date.now()) {
    this.db
      .prepare(
        'INSERT INTO conversation_activity VALUES(?,?,?) ON CONFLICT(channel,root) DO UPDATE SET updated=MAX(updated,excluded.updated)',
      )
      .run(channel, root, at);
    // Only unattributed incoming human messages can inherit a newly chosen owner.
    this.db
      .prepare(
        "UPDATE conversation_events SET session=? WHERE channel=? AND root=? AND session IS NULL AND source='human'",
      )
      .run(session, channel, root);
  }
  delivered(id: string, ts?: string) {
    this.db
      .prepare(
        "UPDATE conversation_events SET state='delivered',ts=COALESCE(?,ts),created=? WHERE id=?",
      )
      .run(
        ts ?? null,
        ts && /^\d+\.\d+$/.test(ts) ? Math.round(Number(ts) * 1000) : Date.now(),
        id,
      );
  }
  internal(id: string, purpose: string, parent?: string) {
    this.db
      .prepare('INSERT OR IGNORE INTO internal_sessions VALUES(?,?,?,?)')
      .run(id, purpose, parent ?? null, Date.now());
  }
  isInternal(id: string) {
    return !!this.db.prepare('SELECT 1 FROM internal_sessions WHERE id=?').get(id);
  }
  context(channel: string, root: string, session: string, question: string, budget = 12000) {
    const rows = this.db
      .prepare(
        "SELECT id,source,text,ts,created FROM conversation_events WHERE channel=? AND root=? AND session=? AND state IN ('received','delivered') ORDER BY created,rowid",
      )
      .all(channel, root, session) as any[];
    const terms = [...new Set(question.toLowerCase().match(/[\p{L}\p{N}_-]{3,}/gu) || [])].filter(
      (t) =>
        ![
          'the',
          'you',
          'what',
          'that',
          'this',
          'have',
          'with',
          'said',
          'remember',
          'could',
          'would',
          'please',
        ].includes(t),
    );
    const ranked = rows
      .map((r) => ({
        r,
        score: terms.reduce((n, t) => n + (r.text.toLowerCase().includes(t) ? t.length : 0), 0),
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.r.created - a.r.created)
      .slice(0, 3)
      .map((x) => x.r);
    const chosen = [
      ...new Map(
        [rows.find((r) => r.ts === root), ...ranked, ...rows.slice(-6)]
          .filter(Boolean)
          .map((r) => [r.ts || r.id, r]),
      ).values(),
    ];
    let left = budget;
    const result = [];
    for (const r of chosen) {
      if (left < 100) break;
      const text = r.text.slice(0, Math.min(left - 100, 4000));
      result.push({ source: r.source, text, at: r.ts || new Date(r.created).toISOString() });
      left -= text.length + 100;
    }
    while (JSON.stringify(result).length > budget && result.length) {
      const last = result[result.length - 1];
      if (last.text.length > 200)
        last.text = last.text.slice(
          0,
          Math.max(100, last.text.length - (JSON.stringify(result).length - budget)),
        );
      else result.pop();
    }
    return JSON.stringify(result);
  }
}
