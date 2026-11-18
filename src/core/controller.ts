import { NativeGoals } from './goals.js';
import type { Store } from '../store.js';
import type { CodexAdapter, Session } from '../runtimes/codex/adapter.js';
import type { RpcMessage } from '../runtimes/codex/rpc.js';
import type { SessionRecovery } from './recovery.js';
import { RecoveryError } from './recovery-operations.js';
export class MainController {
  readonly goals: NativeGoals;
  constructor(
    private store: Store,
    private adapter: CodexAdapter,
    private recovery: SessionRecovery,
    private excluded: (id: string) => boolean,
  ) {
    this.goals = new NativeGoals(adapter, recovery);
    store.db.exec(
      'CREATE TABLE IF NOT EXISTS control_actions(id TEXT PRIMARY KEY,session TEXT,turn TEXT,kind TEXT,state TEXT,updated INTEGER)',
    );
    store.db.exec("UPDATE control_actions SET state='uncertain' WHERE state='sending'");
  }
  async send(
    row: any,
    session: Session,
    kind: 'instruction' | 'resume' | 'interrupt' | 'goal_resume' | 'goal_pause',
    input: string,
  ) {
    if (this.excluded(session.id)) throw Error('Discussion cannot be an execution target');
    const existing = this.store.db
      .prepare('SELECT * FROM control_actions WHERE id=?')
      .get(row.id) as any;
    if (existing) throw Error(`This action is already ${existing.state}; it was not replayed.`);
    this.store.db
      .prepare("INSERT INTO control_actions VALUES(?,?,NULL,?,'sending',?)")
      .run(row.id, session.id, kind, Date.now());
    try {
      const result =
        kind === 'goal_resume' || kind === 'goal_pause'
          ? await this.goals.set(session, kind === 'goal_resume' ? 'active' : 'paused')
          : kind === 'interrupt'
            ? await this.adapter
                .interrupt(session.id)
                .then((r) => ({ mode: 'interrupted', turnId: r?.turnId }))
            : kind === 'resume'
              ? await this.recovery.resume(session, input, `pigeon:${row.id}`)
              : await this.adapter.deliver(session.id, input, `pigeon:${row.id}`);
      const turn = (result as any).turnId || (result as any).turn?.id || null;
      const outcome = turn
        ? (this.store.db
            .prepare('SELECT status FROM turn_outcomes WHERE session=? AND turn=?')
            .get(session.id, turn) as any)
        : undefined;
      this.store.db
        .prepare('UPDATE control_actions SET state=?,turn=?,updated=? WHERE id=?')
        .run(
          kind.startsWith('goal_') ? 'verified' : outcome?.status || 'accepted',
          turn,
          Date.now(),
          row.id,
        );
      return result as any;
    } catch (e) {
      const state = e instanceof RecoveryError && e.code !== 'UNCERTAIN' ? 'failed' : 'uncertain';
      this.store.db
        .prepare('UPDATE control_actions SET state=?,updated=? WHERE id=?')
        .run(state, Date.now(), row.id);
      throw e;
    }
  }
  observe(m: RpcMessage) {
    const p = m.params;
    if (!p?.threadId || !p.turn?.id) return;
    const state =
      m.method === 'turn/started'
        ? 'executing'
        : m.method === 'turn/completed'
          ? p.turn.status
          : undefined;
    if (m.method === 'turn/completed')
      this.recovery.operations?.complete(p.threadId, p.turn.id, p.turn.status);
    if (m.method === 'turn/completed')
      this.store.db
        .prepare('INSERT OR REPLACE INTO turn_outcomes VALUES(?,?,?,?,?)')
        .run(p.threadId, p.turn.id, p.turn.status, null, Date.now());
    if (state)
      this.store.db
        .prepare('UPDATE control_actions SET state=?,updated=? WHERE session=? AND turn=?')
        .run(state, Date.now(), p.threadId, p.turn.id);
  }
}
