import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexAdapter } from '../src/runtimes/codex/adapter.js';
import { Observation } from '../src/core/observation.js';
import { Store } from '../src/store.js';
test('actual runtime events persist active observations and retain the completed fork boundary', async () => {
  const store = new Store(':memory:');
  const adapter = { eventSnapshot: undefined } as any;
  const observation = new Observation(store, adapter);
  try {
    observation.record({
      method: 'turn/completed',
      params: { threadId: 'main', turn: { id: 'seed', status: 'completed' } },
    });
    observation.record({
      method: 'turn/started',
      params: { threadId: 'main', turn: { id: 'active', status: 'inProgress' } },
    });
    observation.record({
      method: 'item/completed',
      params: {
        threadId: 'main',
        turnId: 'active',
        item: {
          id: 'tests',
          type: 'commandExecution',
          command: 'npm test',
          status: 'inProgress',
          aggregatedOutput: '# pass 12',
        },
      },
    });
    const row = store.db.prepare('SELECT * FROM observed WHERE session=?').get('main') as any;
    assert.equal(row.completed, 'seed');
    assert.equal(row.turn, 'active');
    assert.match(row.items, /# pass 12/);
    const snapshot = adapter.eventSnapshot('main', { status: { type: 'active' } });
    assert.equal(snapshot.turns[0].id, 'active');
    assert.equal(snapshot.observationLimited, true);
  } finally {
    store.close();
  }
});
test('history observation capability fallback never starts or steers work', async () => {
  const calls: string[] = [];
  const rpc = {
    async call(method: string, p: any) {
      calls.push(method);
      if (method === 'thread/loaded/list') return { data: ['main'] };
      if (method === 'thread/read')
        return {
          thread: {
            id: 'main',
            cwd: '/app',
            source: 'cli',
            status: { type: 'idle' },
            turns: p.includeTurns ? [{ id: 'completed', items: [] }] : [],
          },
        };
      throw Object.assign(Error('not supported'), { code: -32601 });
    },
  };
  const result = await new CodexAdapter(rpc as any).snapshot('main');
  assert.equal(result.turns[0].id, 'completed');
  assert.ok(!calls.some((c) => /turn\/(start|steer|interrupt)|thread\/resume/.test(c)));
});

test('saved history can be read without loading a main runtime', async () => {
  const calls: string[] = [];
  const adapter = new CodexAdapter({
    async call(method: string, p: any) {
      calls.push(method);
      if (method === 'thread/read')
        return { thread: { id: 'saved', cwd: '/project', status: { type: 'notLoaded' } } };
      if (method === 'thread/turns/list')
        return { data: [{ id: 'old', status: 'interrupted', items: [] }] };
      throw Error('Must not load a worker');
    },
  } as any);
  const snapshot = await adapter.snapshot('saved', true);
  assert.equal(snapshot.status.type, 'notLoaded');
  assert.equal(snapshot.turns[0].status, 'interrupted');
  assert.deepEqual(calls, ['thread/read', 'thread/turns/list']);
});
