import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, symlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionRecovery } from '../src/core/recovery.js';
import { MainController } from '../src/core/controller.js';
import { Store } from '../src/store.js';
test('session selection rejects substring guesses and a different named project in a bound thread', () => {
  const recovery = new SessionRecovery({} as any, () => false);
  const a = {
    id: 'a',
    project: 'test',
    name: 'test',
    cwd: '/test',
    source: 'cli',
    status: 'idle',
    updatedAt: 0,
  };
  const b = { ...a, id: 'b', project: 'AgentLane', name: 'AgentLane' };
  assert.equal(recovery.select([a, b], 'Run tests'), undefined);
  assert.equal(recovery.select([a, b], 'Run tests in AgentLane', 'a'), undefined);
  assert.equal(recovery.select([a, b], 'Continue AgentLane')?.id, 'b');
  const codex = { ...a, id: 'codex', project: 'Codex', name: 'Codex' };
  assert.equal(
    recovery.select(
      [a, b, codex],
      'Continue my last Codex session. For this disposable test, inspect the artifact.',
      'b',
    )?.id,
    'b',
  );
});
test('recovery accepts canonical aliases but rejects a changed project before execution', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pigeon-paths-'));
  const project = join(root, 'project'),
    alias = join(root, 'alias'),
    other = join(root, 'other');
  await mkdir(project);
  await mkdir(other);
  await symlink(project, alias);
  let target = await realpath(project),
    delivered = 0,
    loaded = false;
  const session = {
    id: 'original',
    project: 'project',
    name: 'work',
    cwd: alias,
    status: 'saved',
    source: 'cli',
    updatedAt: 0,
  };
  const adapter = {
    async sessions() {
      return [];
    },
    rpc: {
      async call(method: string) {
        if (method === 'thread/turns/list') return { data: [] };
        if (method === 'thread/resume') loaded = true;
        return {
          thread: { id: 'original', cwd: target, status: { type: loaded ? 'idle' : 'notLoaded' } },
        };
      },
    },
    async deliver() {
      delivered++;
      return { mode: 'started', turn: { id: 'continued' } };
    },
  };
  const recovery = new SessionRecovery(adapter as any, () => false);
  try {
    await recovery.resume(session, 'Continue', 'first');
    assert.equal(delivered, 1);
    recovery.operations.transition('first', 'COMPLETED');
    recovery.operations.store.db
      .prepare('UPDATE recovery_operations SET created=0,updated=0')
      .run();
    target = await realpath(other);
    await assert.rejects(recovery.resume(session, 'Continue', 'second'), /identity changed/);
    assert.equal(delivered, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test('a very fast native completion is not downgraded to acceptance after the RPC reply', async () => {
  const store = new Store(':memory:');
  const session = {
    id: 'original',
    project: 'app',
    name: 'work',
    cwd: '/app',
    status: 'idle',
    source: 'cli',
    updatedAt: 0,
  };
  let controller: MainController;
  const adapter = {
    async deliver() {
      controller.observe({
        method: 'turn/completed',
        params: { threadId: 'original', turn: { id: 'fast', status: 'completed' } },
      });
      return { turn: { id: 'fast' } };
    },
  };
  controller = new MainController(store, adapter as any, {} as any, () => false);
  try {
    await controller.send({ id: 'request' }, session, 'instruction', 'Run tests');
    assert.equal(
      (store.db.prepare('SELECT state FROM control_actions').get() as any).state,
      'completed',
    );
  } finally {
    store.close();
  }
});
test('saved conversation discovery never resumes work; explicit recovery preserves exact identity', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'pigeon-recovery-'));
  const store = new Store(':memory:');
  const calls: any[] = [];
  const session = {
    id: 'original',
    project: 'AgentLane',
    name: 'latency tests',
    cwd,
    status: 'saved',
    source: 'cli',
    updatedAt: 1,
  };
  let loaded = false;
  const adapter = {
    async sessions() {
      return loaded ? [session] : [];
    },
    rpc: {
      async call(method: string, params: any) {
        calls.push({ method, params });
        if (method === 'thread/read')
          return { thread: { ...session, status: { type: loaded ? 'idle' : 'notLoaded' } } };
        if (method === 'thread/turns/list') return { data: [] };
        if (method === 'thread/list')
          return {
            data: [
              { ...session, threadSource: null },
              { ...session, id: 'fork', threadSource: 'pigeon-discussion' },
            ],
          };
        if (method === 'thread/resume') {
          loaded = true;
          return { thread: { id: session.id, cwd } };
        }
        throw Error('Unexpected method');
      },
    },
    async deliver(id: string, input: string) {
      calls.push({ method: 'deliver', id, input });
      return { mode: 'started', turn: { id: 'continuation' } };
    },
  };
  const recovery = new SessionRecovery(adapter as any, (id) => id === 'fork');
  const controller = new MainController(store, adapter as any, recovery, (id) => id === 'fork');
  try {
    assert.deepEqual(
      (await recovery.sessions()).map((s) => s.id),
      ['original'],
    );
    assert.ok(!calls.some((c) => c.method === 'thread/resume'));
    assert.equal(
      recovery.select([session, { ...session, id: 'other' }], 'Continue AgentLane'),
      undefined,
    );
    assert.equal(recovery.select([session], 'Continue AgentLane')?.id, session.id);
    await controller.send({ id: 'explicit-user-message' }, session, 'resume', 'Continue AgentLane');
    assert.deepEqual(calls.find((c) => c.method === 'thread/resume').params, {
      threadId: 'original',
      excludeTurns: true,
    });
    const delivered = calls.find((c) => c.method === 'deliver');
    assert.equal(delivered.id, 'original');
    assert.match(delivered.input, /not a process checkpoint|not a process checkpoint/i);
    assert.match(delivered.input, /Do not blindly replay/);
    await assert.rejects(
      controller.send({ id: 'explicit-user-message' }, session, 'resume', 'Continue'),
      /not replayed/,
    );
    await assert.rejects(
      controller.send({ id: 'wrong' }, { ...session, id: 'fork' }, 'instruction', 'commit'),
      /cannot be an execution target/,
    );
    assert.equal(calls.filter((c) => c.method === 'deliver').length, 1);
  } finally {
    store.close();
    await rm(cwd, { recursive: true, force: true });
  }
});
