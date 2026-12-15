import { readHistory } from './runtimes/codex/adapter.js';
import { Voice } from './conversation/voice.js';
import { validateNativeResponse } from './core/requests/validation.js';
import { createHash, randomUUID } from 'node:crypto';
import { Store } from './store.js';
import { CodexRpc, type RpcMessage } from './runtimes/codex/rpc.js';
export const supportedRequests = new Set([
  'item/commandExecution/requestApproval',
  'item/tool/requestUserInput',
]);
export class Approvals {
  generation = randomUUID();
  constructor(
    private store: Store,
    private rpc: CodexRpc,
    private voice: () => Voice = () => new Voice(),
  ) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS native_messages(
      token TEXT PRIMARY KEY,origin_root TEXT,ts TEXT,desired INTEGER DEFAULT 0,edited INTEGER DEFAULT 0,
      turn_id TEXT,item_id TEXT,identity TEXT,updated INTEGER);
      CREATE TABLE IF NOT EXISTS native_roots(channel TEXT,root TEXT,session TEXT,token TEXT,PRIMARY KEY(channel,root));
      INSERT OR IGNORE INTO native_roots SELECT channel,root,session,token FROM approvals WHERE root<>'' AND NOT EXISTS(SELECT 1 FROM native_messages n WHERE n.token=approvals.token);
      INSERT OR IGNORE INTO native_messages(token,origin_root,ts,updated)
        SELECT a.token,a.root,e.ts,e.created FROM approvals a JOIN conversation_events e ON e.id='approval:'||a.token WHERE e.ts IS NOT NULL;
      UPDATE approvals SET status='uncertain',params=NULL WHERE status IN ('responded','submitting','submitted_unknown');
      UPDATE approvals SET status='disconnected',params=NULL WHERE status='pending';`);
    store.db.exec(`UPDATE native_messages SET desired=desired+1`);
  }
  private change(token: string, status: string, expected?: string) {
    const changed = this.store.db
      .prepare(
        'UPDATE approvals SET status=?,params=NULL WHERE token=? AND (? IS NULL OR status=?)',
      )
      .run(status, token, expected || null, expected || null);
    if (!changed.changes) return;
    this.store.db
      .prepare('UPDATE native_messages SET desired=desired+1,updated=? WHERE token=?')
      .run(Date.now(), token);
  }
  private describe(status: string) {
    return this.voice().say(
      status === 'closed_unknown'
        ? 'nativeClosedUnknown'
        : ['submitting', 'submitted_unknown', 'uncertain'].includes(status)
          ? 'nativeUncertain'
          : 'nativeUnavailable',
    );
  }
  status(token: string) {
    const row = this.store.db
      .prepare('SELECT status FROM approvals WHERE token=?')
      .get(token) as any;
    return {
      status: row?.status || 'unavailable',
      authority: 'codex',
      accepted: null,
      winner: null,
    };
  }
  posted(token: string, ts: string) {
    const row = this.store.db.prepare('SELECT * FROM approvals WHERE token=?').get(token) as any;
    if (!row) return;
    const queued = this.store.db
      .prepare('SELECT text FROM outbox WHERE id=?')
      .get(`approval:${token}`) as any;
    this.store.db.prepare('UPDATE native_messages SET ts=? WHERE token=?').run(ts, token);
    this.store.db.prepare('UPDATE approvals SET root=? WHERE token=?').run(ts, token);
    this.store.db
      .prepare('INSERT OR IGNORE INTO native_roots VALUES(?,?,?,?)')
      .run(row.channel, ts, row.session, token);
    this.store.bind(row.channel, ts, row.session);
    this.store.conversations.record({
      id: `native-root:${token}`,
      channel: row.channel,
      root: ts,
      session: row.session,
      source: 'pigeon',
      text: queued?.text || 'Native human request',
      state: 'delivered',
      ts,
    });
    if (row.status !== 'pending')
      this.store.db
        .prepare('UPDATE native_messages SET desired=desired+1 WHERE token=?')
        .run(token);
  }
  postFailed(token: string) {
    this.change(token, 'uncertain', 'pending');
    const row = this.store.db
      .prepare(
        'SELECT a.channel,n.origin_root FROM approvals a JOIN native_messages n USING(token) WHERE token=?',
      )
      .get(token) as any;
    if (row)
      this.store.post(
        `native-post-unknown:${token}`,
        row.channel,
        row.origin_root,
        this.voice().say('nativePromptUnknown'),
      );
  }
  edits(): any[] {
    return (
      this.store.db
        .prepare(
          `SELECT n.token,n.ts,n.desired,a.channel,a.status FROM native_messages n JOIN approvals a USING(token) WHERE n.ts IS NOT NULL AND n.desired>n.edited ORDER BY n.updated LIMIT 10`,
        )
        .all() as any[]
    ).map((r) => ({ ...r, text: this.describe(r.status) }));
  }
  edited(token: string, version: number) {
    this.store.db
      .prepare('UPDATE native_messages SET edited=MAX(edited,?) WHERE token=?')
      .run(version, token);
  }
  private reconcileAt = 0;
  async reconcile() {
    if (!this.rpc.connected || Date.now() < this.reconcileAt) return;
    this.reconcileAt = Date.now() + 15000;
    for (const row of this.store.db
      .prepare(
        `SELECT a.token,a.session,n.turn_id FROM approvals a JOIN native_messages n USING(token) WHERE a.status IN ('uncertain','disconnected','submitted_unknown') ORDER BY n.updated LIMIT 4`,
      )
      .all() as any[]) {
      try {
        const { thread } = await readHistory(this.rpc, 'thread/read', {
          threadId: row.session,
          includeTurns: true,
        });
        const turn = thread.turns?.find((t: any) => t.id === row.turn_id);
        if (turn && turn.status !== 'inProgress') this.change(row.token, 'closed_unknown');
      } catch {
        /* No receipt or missing history is not a winner. Never replay. */
      }
    }
  }
  disconnect() {
    for (const row of this.store.db
      .prepare(
        "SELECT token FROM approvals WHERE status IN ('pending','submitting','submitted_unknown')",
      )
      .all() as any[])
      this.change(row.token, 'disconnected');
    this.generation = randomUUID();
  }
  receive(m: RpcMessage) {
    const p = m.params;
    if (
      typeof p?.threadId !== 'string' ||
      !p.threadId ||
      !(typeof m.id === 'string' || Number.isSafeInteger(m.id)) ||
      !supportedRequests.has(m.method!)
    )
      return;
    const target = this.store.targets(p.threadId)[0];
    if (!target) return;
    if (
      m.method === 'item/tool/requestUserInput' &&
      (p.isBlocking === false ||
        (p.questions || []).length !== 1 ||
        p.questions.some((q: any) => q.isSecret))
    ) {
      this.store.post(
        `local-input:${this.generation}:${JSON.stringify(m.id)}`,
        target.channel,
        target.root,
        this.voice().say('localInput'),
      );
      return;
    }

    if (
      this.store.db
        .prepare('SELECT token FROM approvals WHERE generation=? AND rpc_id=? ')
        .get(this.generation, JSON.stringify(m.id))
    )
      return;
    const token = randomUUID(),
      expires = Date.now() + 10 * 60 * 1000;
    const command = m.method === 'item/commandExecution/requestApproval';
    // Refuse to offer truncated, additional-permission, or unknown approval variants remotely.
    let actionable =
      command &&
      !!p.command &&
      p.command.length < 2200 &&
      !p.additionalPermissions &&
      (!p.availableDecisions ||
        (Array.isArray(p.availableDecisions) && p.availableDecisions.includes('accept')));
    const text = command
      ? this.commandText(p)
      : this.voice().say('nativeQuestion', {
          question: p.questions
            .map(
              (q: any) =>
                `${q.header}: ${q.question}\n${(q.options || []).map((o: any) => o.label + ': ' + o.description).join('\n')}`,
            )
            .join('\n\n'),
        });
    actionable = actionable && text.length <= 2900;
    this.store.db
      .prepare('INSERT INTO approvals VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(
        token,
        this.generation,
        JSON.stringify(m.id),
        p.threadId,
        target.channel,
        target.root,
        m.method!,
        JSON.stringify({ ...p, _pigeonCanApprove: actionable }),
        'pending',
        expires,
      );
    const blocks: any[] = [
      { type: 'section', text: { type: 'plain_text', text: text.slice(0, 2900) } },
    ];
    const canDeny =
      !p.availableDecisions ||
      (Array.isArray(p.availableDecisions) &&
        p.availableDecisions.some((d: any) => d === 'decline' || d === 'cancel'));
    if (command && (actionable || canDeny))
      blocks.push({
        type: 'actions',
        elements: [
          ...(actionable
            ? [
                {
                  type: 'button',
                  text: { type: 'plain_text', text: this.voice().say('approve') },
                  action_id: 'approval_accept',
                  value: token,
                },
              ]
            : []),
          ...(canDeny
            ? [
                {
                  type: 'button',
                  text: { type: 'plain_text', text: this.voice().say('deny') },
                  action_id: 'approval_decline',
                  value: token,
                },
              ]
            : []),
        ],
      });
    if (command && !actionable)
      blocks.push({
        type: 'section',
        text: {
          type: 'plain_text',
          text: this.voice().say('localApproval'),
        },
      });
    const identity = createHash('sha256')
      .update(JSON.stringify([m.method, p.threadId, p.turnId, p.itemId, p]))
      .digest('hex');
    for (const prior of this.store.db
      .prepare(
        `SELECT a.token FROM approvals a JOIN native_messages n USING(token) WHERE n.identity=? AND a.generation<>? AND a.status IN ('pending','uncertain','disconnected','submitted_unknown')`,
      )
      .all(identity, this.generation) as any[])
      this.change(prior.token, 'superseded');
    this.store.db
      .prepare(
        'INSERT INTO native_messages(token,origin_root,turn_id,item_id,identity,updated) VALUES(?,?,?,?,?,?)',
      )
      .run(token, target.root, p.turnId || null, p.itemId || null, identity, Date.now());
    // Each request owns a top-level Slack thread. A late answer cannot become new work.
    this.store.db.prepare("UPDATE approvals SET root='' WHERE token=?").run(token);
    this.store.post(`approval:${token}`, target.channel, '', text, blocks);
  }
  private commandText(p: any) {
    return this.voice().say('commandApproval', {
      cwd: p.cwd || 'unknown',
      command: p.command || 'not supplied',
      reason: p.reason || 'not supplied',
    });
  }
  resolved(id: unknown, session?: string) {
    if (!(typeof id === 'string' || Number.isSafeInteger(id))) return;
    for (const row of this.store.db
      .prepare(
        `SELECT token FROM approvals WHERE generation=? AND rpc_id=? AND (? IS NULL OR session=?) AND status IN ('pending','submitting','submitted_unknown','uncertain')`,
      )
      .all(this.generation, JSON.stringify(id), session || null, session || null) as any[])
      this.change(row.token, 'closed_unknown');
  }
  submit(token: string, channel: string, root: string, result: unknown) {
    const row = this.store.db
      .prepare(
        "SELECT * FROM approvals WHERE token=? AND channel=? AND root=? AND generation=? AND status='pending' AND expires>?",
      )
      .get(token, channel, root, this.generation, Date.now()) as any;
    if (!row || !this.rpc.connected || this.store.binding(channel, root) !== row.session)
      throw Error('This request expired, disconnected, or was already closed.');
    const p = JSON.parse(row.params);
    validateNativeResponse(row.method, p, result);
    if (
      (result as any).decision === 'accept' &&
      (!p.command ||
        p.command.length >= 2200 ||
        p._pigeonCanApprove !== true ||
        p.additionalPermissions)
    )
      throw Error('Review this request in Codex.');
    // A local one-use claim only prevents duplicate Slack submissions. Codex arbitrates the winner.
    const claimed = this.store.db
      .prepare("UPDATE approvals SET status='submitting' WHERE token=? AND status='pending'")
      .run(token);
    if (claimed.changes !== 1) throw Error('This request has already been submitted.');
    try {
      this.rpc.respond(JSON.parse(row.rpc_id), result);
      // Raw JSON-RPC responses have no acceptance acknowledgement in stock Codex.
      this.change(token, 'submitted_unknown', 'submitting');
    } catch {
      this.change(token, 'uncertain', 'submitting');
    }
    return this.status(token);
  }
  resolve(token: string, channel: string, root: string, decision: 'accept' | 'decline') {
    if (!['accept', 'decline'].includes(decision)) throw Error('Invalid decision');
    const row = this.store.db
      .prepare('SELECT params FROM approvals WHERE token=?')
      .get(token) as any;
    const p = row?.params ? JSON.parse(row.params) : null;
    const selected =
      decision === 'decline' &&
      p?.availableDecisions &&
      !p.availableDecisions.includes('decline') &&
      p.availableDecisions.includes('cancel')
        ? 'cancel'
        : decision;
    return this.submit(token, channel, root, { decision: selected });
  }
  /** Dedicated request roots consume every reply, including late instructions and status words. */
  answer(channel: string, root: string, text: string): boolean {
    const rows = this.store.db
      .prepare(
        'SELECT * FROM approvals WHERE channel=? AND root=? ORDER BY expires DESC,rowid DESC',
      )
      .all(channel, root) as any[];
    if (!rows.length) {
      if (
        !this.store.db
          .prepare('SELECT 1 FROM native_roots WHERE channel=? AND root=?')
          .get(channel, root)
      )
        return false;
      this.store.post(`native-closed:${randomUUID()}`, channel, root, this.describe('expired'));
      return true;
    }
    const row = rows[0];
    const reply = (message: string) =>
      this.store.post(`native-reply:${randomUUID()}`, channel, root, message);
    if (
      row.status !== 'pending' ||
      row.generation !== this.generation ||
      row.expires <= Date.now() ||
      this.store.binding(channel, root) !== row.session
    ) {
      reply(this.describe(row.status));
      return true;
    }
    if (
      rows.filter((r) => r.status === 'pending' && r.generation === this.generation).length !== 1 ||
      row.method !== 'item/tool/requestUserInput'
    ) {
      reply(this.voice().say('nativeUseControls'));
      return true;
    }
    try {
      const p = JSON.parse(row.params);
      this.submit(row.token, channel, root, {
        answers: { [p.questions[0].id]: { answers: [text] } },
      });
      reply(this.describe(this.status(row.token).status));
    } catch {
      reply(this.voice().say('nativeInvalid'));
    }
    return true;
  }
  expire() {
    for (const row of this.store.db
      .prepare("SELECT token FROM approvals WHERE status='pending' AND expires<=?")
      .all(Date.now()) as any[])
      this.change(row.token, 'expired');
  }
}
