import { randomUUID } from 'node:crypto';
import type { Store } from '../../store.js';
import type { Session } from '../../runtimes/codex/adapter.js';
/** Persistent, one-use selection controls. Edits retry independently of runtime delivery. */
export class Selectors {
  constructor(private store: Store) {
    store.db
      .exec(`CREATE TABLE IF NOT EXISTS selectors(id TEXT PRIMARY KEY,channel TEXT,root TEXT,options TEXT,status TEXT,ts TEXT,created INTEGER);
 CREATE TABLE IF NOT EXISTS message_edits(id TEXT PRIMARY KEY,channel TEXT,ts TEXT,text TEXT,sent INTEGER DEFAULT 0);`);
  }
  create(
    channel: string,
    root: string,
    sessions: Session[],
    heading: string,
    project?: string,
    offset = 0,
    stoppedOnly = false,
  ) {
    for (const old of this.store.db
      .prepare(
        "SELECT * FROM selectors WHERE channel=? AND root=? AND status IN ('open','resolving')",
      )
      .all(channel, root) as any[]) {
      this.store.db.prepare("UPDATE selectors SET status='superseded' WHERE id=?").run(old.id);
      if (old.ts)
        this.edit(
          `supersede:${old.id}`,
          channel,
          old.ts,
          'This selection was replaced by a newer one.',
        );
    }
    const groups = new Map<string, Session[]>();
    for (const s of sessions) {
      if (project && s.cwd !== project) continue;
      groups.set(s.cwd, [...(groups.get(s.cwd) || []), s]);
    }
    const options: any[] = [];
    for (const group of groups.values()) {
      const counts = new Map<string, number>();
      for (const s of group) counts.set(s.status, (counts.get(s.status) ?? 0) + 1);
      const relevant = group;
      if (!project && relevant.length > 1)
        options.push({
          project: group[0].cwd,
          stoppedOnly,
          label: `${group[0].project} — ${[...counts].map(([status, n]) => n + ' ' + status).join(', ')}`,
        });
      else
        for (const s of relevant)
          options.push({ session: s.id, label: `${s.project} — ${s.name} (${s.status})` });
    }
    const visible = options.slice(offset, offset + 20),
      id = randomUUID();
    if (options.length > offset + 20)
      visible.push({ offset: offset + 20, project, stoppedOnly, label: 'More results' });
    this.store.db
      .prepare("INSERT INTO selectors VALUES(?,?,?,?,'open',NULL,?)")
      .run(id, channel, root, JSON.stringify(visible), Date.now());
    this.store.post(`selector:${id}`, channel, root, heading, [
      { type: 'section', text: { type: 'plain_text', text: heading } },
      ...visible.map((o, i) => ({
        type: 'section',
        text: { type: 'plain_text', text: o.label.slice(0, 1200) },
        accessory: {
          type: 'button',
          text: {
            type: 'plain_text',
            text: o.offset ? 'Next page' : o.project ? 'Show sessions' : 'Connect',
          },
          action_id: 'session_select',
          value: `${id}:${i}`,
        },
      })),
    ]);
    return id;
  }
  sent(id: string, ts: string) {
    this.store.db.prepare('UPDATE selectors SET ts=? WHERE id=?').run(ts, id);
    const row = this.store.db.prepare('SELECT * FROM selectors WHERE id=?').get(id) as any;
    if (row && !['open', 'resolving'].includes(row.status))
      this.edit(`late:${id}`, row.channel, ts, 'This selection is no longer active.');
  }
  resolve(value: string, channel: string, root: string) {
    const [id, index] = value.split(':');
    const row = this.store.db
      .prepare('SELECT * FROM selectors WHERE id=? AND channel=? AND root=?')
      .get(id, channel, root) as any;
    if (!row || row.status !== 'open' || Date.now() - row.created > 300000 || !/^\d+$/.test(index))
      throw Error('Selection expired');
    const option = JSON.parse(row.options)[Number(index)];
    if (!option) throw Error('Unknown selection');
    const claim = this.store.db
      .prepare("UPDATE selectors SET status='resolving' WHERE id=? AND status='open'")
      .run(id);
    if (claim.changes !== 1) throw Error('Selection already claimed');
    return { row, option };
  }
  finish(id: string, text: string) {
    const row = this.store.db.prepare('SELECT * FROM selectors WHERE id=?').get(id) as any;
    if (!row || !['open', 'resolving'].includes(row.status))
      throw Error('Selection already handled');
    this.store.db.prepare("UPDATE selectors SET status='selected' WHERE id=?").run(id);
    if (row.ts) this.edit(`selected:${id}`, row.channel, row.ts, text);
  }
  connect(id: string, session: string, text: string) {
    const row = this.store.db.prepare('SELECT * FROM selectors WHERE id=?').get(id) as any;
    if (
      !row ||
      row.status !== 'resolving' ||
      !JSON.parse(row.options).some((o: any) => o.session === session)
    )
      throw Error('Invalid selected session');
    this.store.db.exec('BEGIN IMMEDIATE');
    try {
      this.finish(id, text);
      this.store.bind(row.channel, row.root, session);
      this.store.db
        .prepare(
          "UPDATE inbox SET status='queued',target=? WHERE channel=? AND root=? AND status='awaiting_selection' AND created>?",
        )
        .run(session, row.channel, row.root, Date.now() - 300000);
      this.store.db.exec('COMMIT');
    } catch (e) {
      this.store.db.exec('ROLLBACK');
      throw e;
    }
  }
  edit(id: string, channel: string, ts: string, text: string) {
    if (
      id.startsWith('expired:') &&
      this.store.db
        .prepare("SELECT 1 FROM message_edits WHERE channel=? AND ts=? AND id LIKE 'selected:%'")
        .get(channel, ts)
    )
      return;
    this.store.db
      .prepare('INSERT OR IGNORE INTO message_edits VALUES(?,?,?,?,0)')
      .run(id, channel, ts, text);
  }
  edits(): any[] {
    return this.store.db
      .prepare('SELECT * FROM message_edits WHERE sent=0 ORDER BY rowid LIMIT 1')
      .all();
  }
  edited(id: string) {
    this.store.db.prepare('UPDATE message_edits SET sent=1 WHERE id=?').run(id);
  }
}
