import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { SessionRecovery } from '../src/core/recovery.js';
import { RecoveryOperations } from '../src/core/recovery-operations.js';
import { classify } from '../src/router.js';
async function fixture() {
  const cwd = await mkdtemp(join(tmpdir(), 'pigeon-recovery-manager-'));
  const store = new Store(':memory:');
  const session = {
    id: 'original',
    cwd,
    name: 'tests',
    project: 'AgentLane',
    status: 'saved',
    source: 'cli',
    updatedAt: 0,
  };
  const calls: string[] = [];
  const runtime = {
    status: { type: 'notLoaded', activeFlags: [] as string[] },
    failResume: false,
    failDelivery: false,
    deliveries: 0,
    gate: undefined as undefined | Promise<void>,
  };
  const adapter = {
    rpc: {
      connected: true,
      async call(method: string) {
        calls.push(method);
        if (method === 'thread/turns/list')
          return {
            data: [
              {
                id: 'old',
                status: 'interrupted',
                items: [{ type: 'commandExecution', command: 'deploy', status: 'inProgress' }],
              },
            ],
          };
        if (method === 'thread/read') return { thread: { ...session, status: runtime.status } };
        if (method === 'thread/resume') {
          if (runtime.failResume) throw Error('already has an active writer');
          runtime.status = { type: 'idle', activeFlags: [] };
          return {
            thread: { ...session, status: runtime.status },
            sandbox: { type: 'readOnly', networkAccess: false },
            approvalPolicy: 'on-request',
          };
        }
        throw Error(method);
      },
    },
    async deliver(id: string, text: string, key: string, options: any) {
      runtime.deliveries++;
      assert.equal(id, session.id);
      assert.equal(options.requireIdle, true);
      assert.match(text, /If an irreversible operation's outcome cannot be verified/);
      assert.match(text, /'?deploy'?/);
      if (runtime.gate) await runtime.gate;
      if (runtime.failDelivery) throw Error('connection lost');
      return { mode: 'started', turn: { id: 'continuation' } };
    },
  };
  const manager = new SessionRecovery(adapter as any, () => false, store);
  return {
    cwd,
    store,
    session,
    calls,
    runtime,
    adapter,
    manager,
    close: async () => {
      store.close();
      await rm(cwd, { recursive: true, force: true });
    },
  };
}
test('saved recovery captures interrupted evidence and preserves files before original-thread dispatch', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.cwd, 'user-work.txt'), 'preserve me');
    const result = await f.manager.resume(f.session, 'Continue', 'one');
    assert.equal(result.recoveryMode, 'resumed-original-thread');
    assert.equal(f.runtime.deliveries, 1);
    assert.equal(await readFile(join(f.cwd, 'user-work.txt'), 'utf8'), 'preserve me');
    const op = f.manager.operations.get('one');
    assert.equal(op.state, 'EXECUTING');
    assert.equal(JSON.parse(op.verification).lastTurn.status, 'interrupted');
    assert.deepEqual(JSON.parse(op.verification).permissions.sandbox, {
      type: 'readOnly',
      networkAccess: false,
    });
    assert.deepEqual(
      (f.store.db.prepare('SELECT state FROM recovery_events').all() as any[]).map((x) => x.state),
      ['VALIDATING', 'RESUMING', 'VERIFYING', 'READY', 'DISPATCHING', 'EXECUTING'],
    );
  } finally {
    await f.close();
  }
});
test('simultaneous and consecutive resume messages cannot dispatch two continuations', async () => {
  const f = await fixture();
  let release!: () => void;
  try {
    f.runtime.gate = new Promise<void>((r) => (release = r));
    const first = f.manager.resume(f.session, 'Continue', 'one');
    while (f.runtime.deliveries === 0) await new Promise((r) => setTimeout(r, 1));
    await assert.rejects(
      f.manager.resume(f.session, 'Continue it', 'two'),
      /already being checked/,
    );
    release();
    await first;
    const duplicate = await f.manager.resume(f.session, 'Continue it', 'three');
    assert.equal(duplicate.mode, 'already-recovering');
    assert.equal(f.runtime.deliveries, 1);
  } finally {
    release?.();
    await f.close();
  }
});
test('active runtime and pending native approval never receive a new recovery turn', async () => {
  const f = await fixture();
  try {
    f.runtime.status = { type: 'active', activeFlags: ['waitingOnApproval'] };
    await assert.rejects(f.manager.resume(f.session, 'Continue', 'blocked'), /waiting for human/);
    assert.equal(f.manager.operations.get('blocked').state, 'BLOCKED');
    assert.ok(!f.calls.includes('thread/resume'));
    assert.equal(f.runtime.deliveries, 0);
    f.runtime.status = { type: 'active', activeFlags: [] };
    assert.equal((await f.manager.resume(f.session, 'Continue', 'busy')).mode, 'already-running');
    assert.equal(f.runtime.deliveries, 0);
  } finally {
    await f.close();
  }
});
test('writer conflicts fail closed without launching or substituting a conversation', async () => {
  const f = await fixture();
  try {
    f.runtime.failResume = true;
    await assert.rejects(f.manager.resume(f.session, 'Continue', 'one'), /owns this session/);
    assert.equal(f.runtime.deliveries, 0);
    assert.equal(f.manager.operations.get('one').error, 'WRITER_CONFLICT');
  } finally {
    await f.close();
  }
});
test('unknown delivery outcome quarantines recovery and is never automatically replayed', async () => {
  const f = await fixture();
  try {
    f.runtime.failDelivery = true;
    await assert.rejects(f.manager.resume(f.session, 'Continue', 'one'), /won’t replay/);
    assert.equal(f.manager.operations.get('one').state, 'UNCERTAIN');
    await assert.rejects(f.manager.resume(f.session, 'Continue', 'two'), /previous recovery/);
    assert.equal(f.runtime.deliveries, 1);
  } finally {
    await f.close();
  }
});
test('companion restart marks dispatch uncertain and safely interrupts pre-execution attempts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pigeon-recovery-reopen-'));
  const path = join(dir, 'state.sqlite');
  let store = new Store(path);
  let ops = new RecoveryOperations(store);
  ops.begin('dispatch', 'a');
  ops.transition('dispatch', 'DISPATCHING');
  ops.begin('validate', 'b');
  store.close();
  store = new Store(path);
  ops = new RecoveryOperations(store);
  try {
    assert.equal(ops.get('dispatch').state, 'UNCERTAIN');
    assert.equal(ops.get('validate').state, 'INTERRUPTED');
    assert.equal(ops.diagnostics().length, 2);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
test('native completion reconciles known recovery receipt across a companion restart', async () => {
  const f = await fixture();
  try {
    await f.manager.resume(f.session, 'Continue', 'one');
    const reopened = new RecoveryOperations(f.store);
    assert.equal(reopened.get('one').state, 'UNCERTAIN');
    f.store.db
      .prepare('INSERT INTO turn_outcomes VALUES(?,?,?,?,?)')
      .run('original', 'continuation', 'completed', null, Date.now());
    f.store.db.prepare('UPDATE recovery_operations SET created=0').run();
    const duplicate = await f.manager.resume(f.session, 'Continue', 'two');
    assert.equal(duplicate.mode, 'already-recovering');
    assert.equal(reopened.get('one').state, 'COMPLETED');
    assert.equal(f.runtime.deliveries, 1);
  } finally {
    await f.close();
  }
});
test('asking about stopped sessions is read-only; explicit natural continuation routes recovery', () => {
  for (const message of [
    'What happened to AgentLane?',
    "Don't resume anything yet. Just tell me what happened.",
    'Why did the tests stop?',
  ])
    assert.equal(classify(message), 'discuss');
  for (const message of [
    'Pigeon, continue AgentLane.',
    'Okay, continue.',
    'Please resume yesterday’s session.',
    'Restart the browser tests.',
    'Continue. First inspect partial work.',
  ])
    assert.equal(classify(message), 'resume');
  for (const message of [
    'What sessions do I have?',
    "What's unfinished?",
    'Which ones are stopped?',
  ])
    assert.equal(classify(message), 'sessions');
});

test('runtime disconnection quarantines an executing receipt, never restarts a worker', async () => {
  const f = await fixture();
  try {
    await f.manager.resume(f.session, 'Continue', 'one');
    f.manager.operations.disconnected();
    assert.equal(f.manager.operations.get('one').state, 'UNCERTAIN');
    assert.equal(f.manager.operations.get('one').error, 'RUNTIME_DISCONNECTED');
    assert.equal(f.runtime.deliveries, 1);
  } finally {
    await f.close();
  }
});

test('a durable human question blocks continuation until its actual answer is recorded', async () => {
  const f = await fixture();
  try {
    f.store.db.exec('CREATE TABLE human_requests(session TEXT,status TEXT,expires INTEGER)');
    f.store.db
      .prepare('INSERT INTO human_requests VALUES(?,?,?)')
      .run('original', 'pending', Date.now() + 60000);
    await assert.rejects(f.manager.resume(f.session, 'Continue', 'waiting'), /waiting for human/);
    assert.equal(f.runtime.deliveries, 0);
    assert.ok(!f.calls.includes('thread/resume'));
    f.store.db.exec("UPDATE human_requests SET status='answered'");
    await f.manager.resume(f.session, 'Continue', 'answered');
    assert.equal(f.runtime.deliveries, 1);
  } finally {
    await f.close();
  }
});

test('unrecognized native state fails closed rather than treating the session as idle', async () => {
  const f = await fixture();
  try {
    f.runtime.status = { type: 'unknown-future-state', activeFlags: [] };
    await assert.rejects(f.manager.resume(f.session, 'Continue', 'one'), /unknown session state/);
    assert.equal(f.runtime.deliveries, 0);
    assert.ok(!f.calls.includes('thread/resume'));
    assert.equal(f.manager.operations.get('one').error, 'UNSUPPORTED_RUNTIME');
  } finally {
    await f.close();
  }
});
