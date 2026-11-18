import { randomUUID } from 'node:crypto';
import type { Store } from '../store.js';
/** A visible proposal has one authorization/dispatch lifecycle, independent from security approvals. */
export class Handoffs {
  constructor(private store: Store) {
    store.db.exec(
      'CREATE TABLE IF NOT EXISTS handoffs(id TEXT PRIMARY KEY,channel TEXT,root TEXT,main TEXT,instruction TEXT,state TEXT,action TEXT,created INTEGER,updated INTEGER)',
    );
    store.db.exec("UPDATE handoffs SET state='uncertain' WHERE state='sending'");
  }
  latest(channel: string, root: string, main: string): any {
    return this.store.db
      .prepare(
        'SELECT * FROM handoffs WHERE channel=? AND root=? AND main=? ORDER BY created DESC,rowid DESC LIMIT 1',
      )
      .get(channel, root, main);
  }
  offer(channel: string, root: string, main: string, instruction: string) {
    instruction = instruction.trim().slice(0, 2000);
    const prior = this.latest(channel, root, main);
    if (
      prior &&
      prior.instruction === instruction &&
      ['proposed', 'sending', 'delivered', 'uncertain'].includes(prior.state)
    )
      return { ...prior, repeated: true };
    this.store.db
      .prepare(
        "UPDATE handoffs SET state='superseded' WHERE channel=? AND root=? AND state='proposed'",
      )
      .run(channel, root);
    const id = randomUUID();
    this.store.db
      .prepare("INSERT INTO handoffs VALUES(?,?,?,?,?,'proposed',NULL,?,?)")
      .run(id, channel, root, main, instruction, Date.now(), Date.now());
    return this.latest(channel, root, main);
  }
  start(channel: string, root: string, main: string, instruction: string, action: string) {
    const existing = this.store.db.prepare('SELECT 1 FROM handoffs WHERE action=?').get(action);
    if (existing) return;
    this.store.db
      .prepare(
        "UPDATE handoffs SET state='superseded' WHERE channel=? AND root=? AND state='proposed'",
      )
      .run(channel, root);
    this.store.db
      .prepare("INSERT INTO handoffs VALUES(?,?,?,?,?,'sending',?,?,?)")
      .run(
        randomUUID(),
        channel,
        root,
        main,
        instruction.slice(0, 2000),
        action,
        Date.now(),
        Date.now(),
      );
  }
  claim(channel: string, root: string, main: string, action: string) {
    const row = this.latest(channel, root, main);
    if (!row || row.state !== 'proposed') throw Error('No pending proposal');
    const result = this.store.db
      .prepare(
        "UPDATE handoffs SET state='sending',action=?,updated=? WHERE id=? AND state='proposed'",
      )
      .run(action, Date.now(), row.id);
    if (result.changes !== 1) throw Error('Proposal already claimed');
    return row.instruction as string;
  }
  result(action: string, state: 'delivered' | 'failed' | 'uncertain') {
    this.store.db
      .prepare("UPDATE handoffs SET state=?,updated=? WHERE action=? AND state='sending'")
      .run(state, Date.now(), action);
  }
}
