import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexAdapter } from '../src/runtimes/codex/adapter.js';
function fixture(active = true) {
  const calls: any[] = [];
  const rpc = {
    async call(method: string, params: any) {
      calls.push({ method, params });
      if (method === 'thread/loaded/list') return { data: ['original'], nextCursor: null };
      if (method === 'thread/read')
        return {
          thread: {
            id: 'original',
            cwd: '/project',
            source: 'cli',
            status: { type: active ? 'active' : 'idle' },
            turns: active ? [{ id: 'turn-1', status: 'inProgress' }] : [],
          },
        };
      if (method === 'thread/turns/list')
        return { data: active ? [{ id: 'turn-1', status: 'inProgress', items: [] }] : [] };
      if (method === 'turn/steer') return { turnId: 'turn-1' };
      return {};
    },
  };
  return { adapter: new CodexAdapter(rpc as any), calls };
}
test('steers original active turn with a turn precondition and no policy overrides', async () => {
  const { adapter, calls } = fixture();
  assert.equal(
    (await adapter.deliver('original', 'prioritize latency', 'event-1')).mode,
    'steered',
  );
  const steer = calls.find((c) => c.method === 'turn/steer');
  assert.equal(steer.params.expectedTurnId, 'turn-1');
  assert.equal(steer.params.threadId, 'original');
  assert.deepEqual(calls.find((c) => c.method === 'thread/resume').params, {
    threadId: 'original',
    excludeTurns: true,
  });
  assert.ok(!calls.some((c) => c.method === 'thread/start' || c.method === 'turn/start'));
});
test('does not resume or control an unloaded historical session', async () => {
  const { adapter, calls } = fixture();
  await assert.rejects(adapter.deliver('historical', 'change work', 'e'), /no longer loaded/);
  assert.ok(!calls.some((c) => c.method === 'thread/resume'));
});
test('starts a turn in the existing idle thread', async () => {
  const { adapter, calls } = fixture(false);
  assert.equal((await adapter.deliver('original', 'continue', 'e')).mode, 'started');
  assert.equal(calls.find((c) => c.method === 'turn/start').params.threadId, 'original');
});

test('routing reads turn summaries so a large tool result cannot break the control connection', async () => {
  const { adapter, calls } = fixture();
  await adapter.deliver('original', 'hello', 'e');
  assert.equal(calls.find((c) => c.method === 'thread/turns/list').params.itemsView, 'summary');
});
test('discovery rejects mismatched identities and propagates a transport loss', async () => {
  let connected = true;
  const rpc = {
    get connected() {
      return connected;
    },
    async call(method: string, p: any) {
      if (method === 'thread/loaded/list') return { data: ['idle', 'busy', 'wrong', 'temporary'] };
      if (!connected) throw Error('lost socket');
      return {
        thread: {
          ephemeral: p.threadId === 'temporary',
          id: p.threadId === 'wrong' ? 'other' : p.threadId,
          cwd: '/project',
          source: 'cli',
          status: { type: p.threadId === 'busy' ? 'active' : 'idle' },
        },
      };
    },
  };
  const adapter = new CodexAdapter(rpc as any);
  assert.deepEqual(
    (await adapter.sessions()).map((s) => s.status),
    ['idle', 'active'],
  );
  connected = false;
  await assert.rejects(adapter.sessions(), /lost socket/);
});
