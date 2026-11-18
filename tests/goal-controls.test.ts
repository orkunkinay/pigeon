import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { NativeGoals } from '../src/core/goals.js';
import { Handoffs } from '../src/core/handoffs.js';
import { classify, goalControl } from '../src/router.js';
const session = {
  id: 'original',
  project: 'Vendra',
  name: 'work',
  cwd: '/project',
  status: 'idle',
  updatedAt: 0,
  source: 'cli',
};
function fixture() {
  const store = new Store(':memory:');
  const goal: any = {
    objective: 'Preserve privacy and existing acceptance gates',
    status: 'paused',
    createdAt: 1,
    tokenBudget: 8000,
    tokensUsed: 30,
  };
  const calls: any[] = [];
  let blocked = false;
  const adapter = {
    rpc: {
      async call(method: string, p: any) {
        calls.push({ method, p });
        if (method === 'thread/goal/get') return { goal: { ...goal } };
        if (method === 'thread/goal/set') {
          goal.status = p.status;
          return { goal: { ...goal } };
        }
        throw Error('Must not start a chat turn');
      },
    },
  };
  const recovery = {
    async inspect() {
      return { loaded: true, blocked };
    },
    async ensureLoaded() {
      if (blocked) throw Error('blocked');
      return { loaded: true };
    },
  };
  return {
    store,
    goal,
    calls,
    setBlocked() {
      blocked = true;
    },
    control: new NativeGoals(adapter as any, recovery as any),
  };
}
test('the reported goal requests and polite confirmation route to concrete control paths', () => {
  for (const s of [
    'Can you resume the goal?',
    '/goal resume',
    "Just type /goal resume and let it do it's thing",
    'Please unpause the programme goal.',
  ])
    assert.equal(classify(s), 'goal_resume');
  for (const s of ['Yes please', 'Yes, please.', 'Sure', 'Go ahead'])
    assert.equal(classify(s), 'ambiguous');
  for (const s of [
    'Would resuming the goal help?',
    'What does /goal resume do?',
    'Do not resume the goal.',
  ])
    assert.equal(goalControl(s), undefined);
});
test('native goal resumption changes the flag and verifies it without a coding turn or budget edits', async () => {
  const f = fixture();
  try {
    const r = await f.control.set(session, 'active');
    assert.equal(r.goalStatus, 'active');
    assert.equal(r.goalIdentityPreserved, true);
    assert.deepEqual(f.calls.find((c) => c.method === 'thread/goal/set').p, {
      threadId: 'original',
      status: 'active',
      origin: 'user',
    });
    assert.ok(f.calls.every((c) => c.method.startsWith('thread/goal/')));
    assert.equal(f.goal.tokenBudget, 8000);
    assert.match(f.goal.objective, /privacy/);
  } finally {
    f.store.close();
  }
});
test('an already active goal is observed without sending another setter', async () => {
  const f = fixture();
  try {
    f.goal.status = 'active';
    assert.equal((await f.control.set(session, 'active')).mode, 'goal-already-set');
    assert.ok(!f.calls.some((c) => c.method === 'thread/goal/set'));
  } finally {
    f.store.close();
  }
});
test('no goal and completed goals are not silently created or restarted', async () => {
  const f = fixture();
  try {
    f.goal.status = 'complete';
    await assert.rejects(f.control.set(session, 'active'), /already complete/);
    assert.ok(!f.calls.some((c) => c.method === 'thread/goal/set'));
  } finally {
    f.store.close();
  }
});
test('a native approval blocks resume without bypassing the coordinator', async () => {
  const f = fixture();
  try {
    f.goal.status = 'active';
    f.setBlocked();
    await assert.rejects(f.control.set(session, 'active'), /waiting for a human/);
    assert.ok(!f.calls.some((c) => c.method === 'thread/goal/set'));
  } finally {
    f.store.close();
  }
});
test('goal API loss cannot fall back to ordinary chat delivery', async () => {
  const store = new Store(':memory:');
  const calls: string[] = [];
  try {
    const control = new NativeGoals(
      {
        rpc: {
          async call(m: string) {
            calls.push(m);
            throw Error('unsupported');
          },
        },
      } as any,
      {} as any,
    );
    await assert.rejects(control.set(session, 'active'), /unavailable/);
    assert.deepEqual(calls, ['thread/goal/get']);
  } finally {
    store.close();
  }
});
test('a visible handoff can be claimed once, and a delivered proposal is not offered again', () => {
  const store = new Store(':memory:');
  try {
    const h = new Handoffs(store);
    h.offer('D', 'root', 'main', '/goal resume');
    assert.equal(h.claim('D', 'root', 'main', 'yes-please'), '/goal resume');
    assert.throws(() => h.claim('D', 'root', 'main', 'again'));
    h.result('yes-please', 'delivered');
    assert.equal(h.offer('D', 'root', 'main', '/goal resume').state, 'delivered');
    assert.equal(h.latest('D', 'root', 'main').action, 'yes-please');
  } finally {
    store.close();
  }
});
test('a crashed handoff becomes uncertain and cannot gain authorization from another yes', () => {
  const store = new Store(':memory:');
  try {
    const h = new Handoffs(store);
    h.offer('D', 'root', 'main', 'Run the tests');
    h.claim('D', 'root', 'main', 'send');
    const restarted = new Handoffs(store);
    assert.equal(restarted.latest('D', 'root', 'main').state, 'uncertain');
    assert.throws(() => restarted.claim('D', 'root', 'main', 'yes'));
  } finally {
    store.close();
  }
});

test('missing goals never create a replacement objective', async () => {
  const calls: string[] = [];
  const control = new NativeGoals(
    {
      rpc: {
        async call(method: string) {
          calls.push(method);
          return { goal: null };
        },
      },
    } as any,
    {} as any,
  );
  await assert.rejects(control.set(session, 'active'), /no native goal/);
  assert.deepEqual(calls, ['thread/goal/get']);
});

test('a lost native setter receipt is uncertain, with no chat fallback or retry', async () => {
  const f = fixture();
  try {
    const original = (f.control as any).adapter.rpc.call;
    (f.control as any).adapter.rpc.call = async (method: string, p: any) => {
      const result = await original(method, p);
      if (method === 'thread/goal/set') throw Error('connection lost after applying');
      return result;
    };
    await assert.rejects(f.control.set(session, 'active'), (e: any) => e.code === 'UNCERTAIN');
    assert.equal(f.goal.status, 'active');
    assert.equal(f.calls.filter((c) => c.method === 'thread/goal/set').length, 1);
    assert.ok(f.calls.every((c) => c.method.startsWith('thread/goal/')));
  } finally {
    f.store.close();
  }
});

test('pausing a native goal does not start or interrupt a coding turn', async () => {
  const f = fixture();
  try {
    f.goal.status = 'active';
    assert.equal((await f.control.set(session, 'paused')).goalStatus, 'paused');
    assert.ok(f.calls.every((c) => c.method.startsWith('thread/goal/')));
  } finally {
    f.store.close();
  }
});

test('a goal completed while recovery connects is not restarted', async () => {
  const f = fixture();
  try {
    (f.control as any).recovery.ensureLoaded = async () => {
      f.goal.status = 'complete';
    };
    await assert.rejects(f.control.set(session, 'active'), /completed during recovery/);
    assert.ok(!f.calls.some((c) => c.method === 'thread/goal/set'));
  } finally {
    f.store.close();
  }
});
