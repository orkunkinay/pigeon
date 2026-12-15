import { Conversations } from './core/conversations.js';
import { Voice } from './conversation/voice.js';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
export class Store {
  readonly db: DatabaseSync;
  readonly conversations: Conversations;
  constructor(
    path: string,
    private voice: () => Voice = () => new Voice(),
  ) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    if (path !== ':memory:') chmodSync(path, 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
   CREATE TABLE IF NOT EXISTS bindings(channel TEXT, root TEXT, session TEXT NOT NULL, PRIMARY KEY(channel,root));
   CREATE TABLE IF NOT EXISTS inbox(id TEXT PRIMARY KEY, channel TEXT, root TEXT, text TEXT, status TEXT, created INTEGER);
   CREATE TABLE IF NOT EXISTS outbox(id TEXT PRIMARY KEY, channel TEXT, root TEXT, text TEXT, blocks TEXT, sent INTEGER DEFAULT 0, created INTEGER);
   CREATE TABLE IF NOT EXISTS approvals(token TEXT PRIMARY KEY, generation TEXT, rpc_id TEXT, session TEXT, channel TEXT, root TEXT, method TEXT, params TEXT, status TEXT, expires INTEGER);
   CREATE TABLE IF NOT EXISTS dialogue(channel TEXT, root TEXT, session TEXT, question TEXT, answer TEXT, updated INTEGER, PRIMARY KEY(channel,root));
   CREATE TABLE IF NOT EXISTS awaited_replies(session TEXT, turn TEXT, channel TEXT, root TEXT, question TEXT, created INTEGER, answered INTEGER DEFAULT 0, PRIMARY KEY(session,turn));
   CREATE TABLE IF NOT EXISTS turn_outcomes(session TEXT, turn TEXT, status TEXT, error TEXT, created INTEGER, PRIMARY KEY(session,turn));
   CREATE TABLE IF NOT EXISTS turn_messages(session TEXT, turn TEXT, item TEXT, text TEXT, PRIMARY KEY(session,turn));
   CREATE TABLE IF NOT EXISTS progress_notifications(session TEXT PRIMARY KEY, updated INTEGER);
   CREATE TABLE IF NOT EXISTS watches(session TEXT PRIMARY KEY, channel TEXT, root TEXT, turn TEXT);
  `);
    if (
      !(this.db.prepare('PRAGMA table_info(inbox)').all() as any[]).some((c) => c.name === 'target')
    ) {
      this.db.exec(`ALTER TABLE inbox ADD COLUMN target TEXT;
      UPDATE inbox SET target=(SELECT session FROM bindings WHERE bindings.channel=inbox.channel AND bindings.root=inbox.root) WHERE status='queued'`);
    }
    this.conversations = new Conversations(this.db);
    if (
      !(this.db.prepare('PRAGMA table_info(watches)').all() as any[]).some((c) => c.name === 'turn')
    ) {
      this.db.exec('ALTER TABLE watches ADD COLUMN turn TEXT; DELETE FROM watches;');
    }
    if (
      !(this.db.prepare('PRAGMA table_info(awaited_replies)').all() as any[]).some(
        (c) => c.name === 'answered',
      )
    )
      this.db.exec('ALTER TABLE awaited_replies ADD COLUMN answered INTEGER DEFAULT 0');
    // Never replay a potentially delivered instruction after a crash.
    const interrupted = this.db
      .prepare("SELECT id,channel,root FROM inbox WHERE status='sending'")
      .all() as any[];
    this.db.exec("UPDATE inbox SET status='uncertain',text=NULL WHERE status='sending'");
    for (const row of interrupted)
      this.post(`recovery:${row.id}`, row.channel, row.root, this.voice().say('recovered'));
    this.prune();
  }
  bind(channel: string, root: string, session: string, at = Date.now()) {
    if (this.binding(channel, root) !== session) {
      this.db.prepare('DELETE FROM dialogue WHERE channel=? AND root=?').run(channel, root);
      this.db
        .prepare(
          "UPDATE approvals SET status='superseded',params=NULL WHERE channel=? AND root=? AND session<>? AND status='pending'",
        )
        .run(channel, root, session);
      this.db
        .prepare('DELETE FROM watches WHERE channel=? AND root=? AND session<>?')
        .run(channel, root, session);
      this.db
        .prepare('DELETE FROM awaited_replies WHERE channel=? AND root=? AND session<>?')
        .run(channel, root, session);
      if (
        this.db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='human_requests'")
          .get()
      )
        this.db
          .prepare(
            "UPDATE human_requests SET status='superseded',response=NULL WHERE channel=? AND root=? AND session<>? AND status='pending'",
          )
          .run(channel, root, session);
      if (
        this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='handoffs'").get()
      )
        this.db
          .prepare(
            "UPDATE handoffs SET state='superseded' WHERE channel=? AND root=? AND state='proposed'",
          )
          .run(channel, root);
      if (
        this.db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='discussions'")
          .get()
      )
        this.db
          .prepare('UPDATE discussions SET proposal=NULL WHERE channel=? AND root=?')
          .run(channel, root);
      if (
        this.db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='discussion_history'")
          .get()
      )
        this.db
          .prepare('DELETE FROM discussion_history WHERE channel=? AND root=?')
          .run(channel, root);
    }
    this.db.prepare('INSERT OR REPLACE INTO bindings VALUES(?,?,?)').run(channel, root, session);
    this.conversations.bind(channel, root, session, at);
  }
  binding(channel: string, root: string): string | undefined {
    return (
      this.db
        .prepare('SELECT session FROM bindings WHERE channel=? AND root=?')
        .get(channel, root) as any
    )?.session;
  }
  targets(session: string): { channel: string; root: string }[] {
    const human = this.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='human_roots'")
      .get();
    const native = this.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='native_roots'")
      .get();
    return this.db
      .prepare(
        `SELECT bindings.channel,bindings.root FROM bindings LEFT JOIN conversation_activity USING(channel,root) WHERE session=?
      ${native ? 'AND NOT EXISTS (SELECT 1 FROM native_roots n WHERE n.root=bindings.root AND n.channel=bindings.channel)' : ''}
      ${human ? 'AND NOT EXISTS (SELECT 1 FROM human_roots h WHERE h.root=bindings.root AND h.channel=bindings.channel)' : ''}
      ORDER BY COALESCE(conversation_activity.updated,0) DESC,bindings.rowid DESC LIMIT 1`,
      )
      .all(session) as any;
  }
  remember(channel: string, root: string, session: string, question: string, answer: string) {
    if (this.binding(channel, root) !== session) return;
    this.db
      .prepare('INSERT OR REPLACE INTO dialogue VALUES(?,?,?,?,?,?)')
      .run(channel, root, session, question.slice(0, 2000), answer.slice(0, 3000), Date.now());
  }
  conversation(
    channel: string,
    root: string,
    session: string,
  ): { question: string; answer: string; recordedAt: string } | undefined {
    if (this.binding(channel, root) !== session) return;
    const row = this.db
      .prepare(
        'SELECT question,answer,updated FROM dialogue WHERE channel=? AND root=? AND session=?',
      )
      .get(channel, root, session) as any;
    return row
      ? {
          question: row.question,
          answer: row.answer,
          recordedAt: new Date(row.updated).toISOString(),
        }
      : undefined;
  }
  expectReply(session: string, turn: string, channel: string, root: string, question: string) {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO awaited_replies(session,turn,channel,root,question,created) VALUES(?,?,?,?,?,?)',
      )
      .run(session, turn, channel, root, question.slice(0, 2000), Date.now());
  }
  enqueue(id: string, channel: string, root: string, text: string) {
    return (
      this.db
        .prepare("INSERT OR IGNORE INTO inbox VALUES(?,?,?,?,'queued',?,?)")
        .run(id, channel, root, text, Date.now(), this.binding(channel, root) ?? null).changes > 0
    );
  }
  isHumanRoot(channel: string, root: string) {
    return (
      !!this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='human_roots'")
        .get() &&
      !!this.db.prepare('SELECT 1 FROM human_roots WHERE channel=? AND root=?').get(channel, root)
    );
  }
  queued(offline = false): any[] {
    if (offline)
      return this.db
        .prepare(
          `SELECT i.* FROM inbox i WHERE i.status='queued' AND
      (EXISTS(SELECT 1 FROM human_roots h WHERE h.channel=i.channel AND h.root=i.root)
      OR NOT EXISTS(SELECT 1 FROM outbox o WHERE o.id='queued:'||i.id))
      ORDER BY i.created,i.rowid LIMIT 25`,
        )
        .all();
    return this.db
      .prepare("SELECT * FROM inbox WHERE status='queued' ORDER BY created,rowid LIMIT 25")
      .all();
  }
  state(id: string, status: string) {
    this.db
      .prepare(
        "UPDATE inbox SET status=?,text=CASE WHEN ? IN ('done','uncertain','expired','failed') THEN NULL ELSE text END WHERE id=?",
      )
      .run(status, status, id);
  }
  post(id: string, channel: string, root: string, text: string, blocks?: unknown[]) {
    const chunks = blocks ? [text.slice(0, 3500)] : text.match(/[\s\S]{1,3500}/gu) || [''];
    for (let n = 0; n < chunks.length; n++) {
      if (!id.startsWith('selector:'))
        this.conversations.record({
          id: n === 0 ? id : `${id}:part:${n}`,
          channel,
          root,
          session: this.binding(channel, root),
          source:
            id.startsWith('agent:') || id.startsWith('final:')
              ? 'main'
              : id.startsWith('discussion:')
                ? 'discussion'
                : 'pigeon',
          text: chunks[n],
          state: 'queued',
        });
      this.db
        .prepare(
          'INSERT OR IGNORE INTO outbox(id,channel,root,text,blocks,created) VALUES(?,?,?,?,?,?)',
        )
        .run(
          n === 0 ? id : `${id}:part:${n}`,
          channel,
          root,
          chunks[n],
          n === 0 && blocks ? JSON.stringify(blocks) : null,
          Date.now(),
        );
    }
  }
  expireQueued() {
    const rows = this.db
      .prepare(
        "SELECT id,channel,root FROM inbox WHERE status IN ('queued','awaiting_selection') AND created<?",
      )
      .all(Date.now() - 300000) as any[];
    for (const row of rows) {
      this.discardQueueNotice(row.id);
      this.state(row.id, 'expired');
      this.post(`expired:${row.id}`, row.channel, row.root, this.voice().say('expired'));
    }
  }

  outgoing(): any[] {
    return this.db
      .prepare('SELECT * FROM outbox WHERE sent=0 ORDER BY created,rowid LIMIT 25')
      .all();
  }
  sent(id: string, ts?: string) {
    this.conversations.delivered(id, ts);
    this.db.prepare('UPDATE outbox SET sent=1,text=NULL,blocks=NULL WHERE id=?').run(id);
  }
  discardQueueNotice(id: string) {
    const key = 'queued:' + id;
    if (this.db.prepare('SELECT 1 FROM outbox WHERE id=? AND sent=0').get(key)) this.discard(key);
  }
  discard(id: string) {
    this.db.prepare("UPDATE conversation_events SET state='cancelled' WHERE id=?").run(id);
    this.db.prepare('UPDATE outbox SET sent=1,text=NULL,blocks=NULL WHERE id=?').run(id);
  }
  invalidateApprovals() {
    this.db.exec("UPDATE approvals SET status='disconnected',params=NULL WHERE status='pending'");
  }
  prune() {
    const cutoff = Date.now() - 7 * 86400000;
    this.db
      .prepare(
        'DELETE FROM dialogue WHERE NOT EXISTS (SELECT 1 FROM bindings WHERE bindings.channel=dialogue.channel AND bindings.root=dialogue.root AND bindings.session=dialogue.session)',
      )
      .run();
    this.db.prepare('DELETE FROM awaited_replies WHERE created<?').run(Date.now() - 86400000);
    this.db
      .prepare(
        'DELETE FROM turn_messages WHERE EXISTS (SELECT 1 FROM turn_outcomes WHERE turn_outcomes.session=turn_messages.session AND turn_outcomes.turn=turn_messages.turn AND created<?)',
      )
      .run(Date.now() - 86400000);
    this.db.prepare('DELETE FROM turn_outcomes WHERE created<?').run(Date.now() - 86400000);
    this.db
      .prepare(
        'DELETE FROM turn_messages WHERE rowid NOT IN (SELECT rowid FROM turn_messages ORDER BY rowid DESC LIMIT 100)',
      )
      .run();
    this.db.prepare('DELETE FROM inbox WHERE created<?').run(cutoff);
    this.db.prepare('DELETE FROM outbox WHERE created<?').run(cutoff);
    this.db.prepare('DELETE FROM approvals WHERE expires<?').run(Date.now() - 86400000);
  }
  close() {
    this.db.close();
  }
}
