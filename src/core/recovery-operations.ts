import type { Store } from '../store.js';
export type RecoveryState =
  | 'DISCOVERED'
  | 'VALIDATING'
  | 'RESUMING'
  | 'VERIFYING'
  | 'READY'
  | 'DISPATCHING'
  | 'EXECUTING'
  | 'COMPLETED'
  | 'INTERRUPTED'
  | 'FAILED'
  | 'BLOCKED'
  | 'UNCERTAIN';
export class RecoveryError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export class RecoveryOperations {
  constructor(readonly store: Store) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS recovery_operations(
      id TEXT PRIMARY KEY,session TEXT NOT NULL,state TEXT NOT NULL,mode TEXT,turn TEXT,
      error TEXT,verification TEXT,created INTEGER NOT NULL,updated INTEGER NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS recovery_session_lock ON recovery_operations(session)
      WHERE state IN ('DISCOVERED','VALIDATING','RESUMING','VERIFYING','READY','DISPATCHING','EXECUTING','UNCERTAIN');
      CREATE TABLE IF NOT EXISTS recovery_events(operation TEXT,state TEXT,time INTEGER);
      UPDATE recovery_operations SET state='UNCERTAIN',error='COMPANION_RESTART' WHERE state IN ('DISPATCHING','EXECUTING');
      UPDATE recovery_operations SET state='INTERRUPTED',error='COMPANION_RESTART_BEFORE_EXECUTION'
      WHERE state IN ('DISCOVERED','VALIDATING','RESUMING','VERIFYING','READY');`);
  }
  get(id: string): any {
    return this.store.db.prepare('SELECT * FROM recovery_operations WHERE id=?').get(id);
  }
  latest(session: string): any {
    return this.store.db
      .prepare(
        'SELECT * FROM recovery_operations WHERE session=? ORDER BY created DESC,rowid DESC LIMIT 1',
      )
      .get(session);
  }
  begin(id: string, session: string) {
    const exact = this.get(id);
    if (exact) return exact;
    const prior = this.latest(session);
    if (
      prior &&
      (['EXECUTING', 'UNCERTAIN'].includes(prior.state) ||
        (['COMPLETED'].includes(prior.state) && Date.now() - prior.updated < 30000))
    )
      return prior;
    try {
      this.store.db
        .prepare("INSERT INTO recovery_operations VALUES(?,?,'DISCOVERED',NULL,NULL,NULL,NULL,?,?)")
        .run(id, session, Date.now(), Date.now());
    } catch {
      throw new RecoveryError(
        'RECOVERY_BUSY',
        'A recovery is already being checked for this session. I haven’t started another.',
      );
    }
    this.transition(id, 'VALIDATING');
    return undefined;
  }
  transition(
    id: string,
    state: RecoveryState,
    data: { mode?: string; turn?: string; error?: string; verification?: unknown } = {},
  ) {
    this.store.db
      .prepare(
        'UPDATE recovery_operations SET state=?,mode=COALESCE(?,mode),turn=COALESCE(?,turn),error=?,verification=COALESCE(?,verification),updated=? WHERE id=?',
      )
      .run(
        state,
        data.mode ?? null,
        data.turn ?? null,
        data.error ?? null,
        data.verification ? JSON.stringify(data.verification) : null,
        Date.now(),
        id,
      );
    this.store.db.prepare('INSERT INTO recovery_events VALUES(?,?,?)').run(id, state, Date.now());
  }
  complete(session: string, turn: string, status: string) {
    const state: RecoveryState =
      status === 'completed' ? 'COMPLETED' : status === 'interrupted' ? 'INTERRUPTED' : 'FAILED';
    for (const row of this.store.db
      .prepare(
        "SELECT id FROM recovery_operations WHERE session=? AND turn=? AND state IN ('EXECUTING','UNCERTAIN')",
      )
      .all(session, turn) as any[])
      this.transition(row.id, state);
  }
  disconnected() {
    for (const row of this.store.db
      .prepare("SELECT id FROM recovery_operations WHERE state IN ('DISPATCHING','EXECUTING')")
      .all() as any[])
      this.transition(row.id, 'UNCERTAIN', { error: 'RUNTIME_DISCONNECTED' });
  }
  diagnostics() {
    return this.store.db
      .prepare(
        'SELECT id,session,state,mode,turn,error,updated FROM recovery_operations ORDER BY updated DESC LIMIT 10',
      )
      .all();
  }
}
