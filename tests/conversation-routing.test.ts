import { Approvals } from '../src/approvals.js';
import { Notifications } from '../src/conversation/notifications.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SlackBridge } from '../src/transports/slack/bridge.js';
import { Store } from '../src/store.js';
import { Voice } from '../src/conversation/voice.js';
import { Discussions } from '../src/core/discussions.js';
import { Observation } from '../src/core/observation.js';
import { MainController } from '../src/core/controller.js';
import { selectSession } from '../src/router.js';
/** Exercise the real routing method with a local runtime fixture; no Slack connection or model. */
function setup(output = 'Tests: 2 failed, 18 passed, 20 total') {
  const store = new Store(':memory:');
  store.bind('D', 'root', 'original');
  const delivered: string[] = [];
  const nativeCalls: any[] = [];
  const goal = {
    status: 'paused',
    objective: 'Keep privacy and suite gates',
    tokenBudget: 8000,
    createdAt: 1,
  };
  const session = {
    id: 'original',
    project: 'AgentLane',
    name: 'AgentLane',
    cwd: '/app',
    status: 'active',
    updatedAt: 0,
    source: 'cli',
  };
  const adapter = {
    rpc: {
      async call(method: string, p: any) {
        nativeCalls.push({ method, p });
        if (method === 'thread/goal/get') return { goal: { ...goal } };
        if (method === 'thread/goal/set') {
          goal.status = p.status;
          return { goal: { ...goal } };
        }
        throw Error('Unexpected native API');
      },
    },
    async sessions() {
      return [session];
    },
    async snapshot() {
      return {
        status: { type: 'active' },
        turns: [
          { items: [{ type: 'commandExecution', command: 'npm test', aggregatedOutput: output }] },
        ],
      };
    },
    async deliver(_id: string, text: string) {
      delivered.push(text);
      return { mode: 'steered', turnId: 'same-turn' };
    },
  };
  const observation = new Observation(store, adapter as any);
  const discussions = new Discussions(
    store,
    { connected: false } as any,
    observation,
    () => new Voice(),
  );
  const recovery = {
    async inspect() {
      return { loaded: true, blocked: false };
    },
    async ensureLoaded() {
      return { loaded: true, blocked: false };
    },
    async bound() {
      return session;
    },
    async sessions() {
      throw Error('Bound conversations must not rediscover projects');
    },
    select(s: any, _text: string, bound: string) {
      return selectSession(s, bound);
    },
  };
  const controller = new MainController(store, adapter as any, recovery as any, (id) =>
    discussions.owns(id),
  );
  const context = {
    store,
    async hydrate() {},
    voice: new Voice(),
    adapter,
    observation,
    discussions,
    recovery,
    controller,
    notifications: new Notifications(
      store,
      () => new Voice(),
      async () => session.project,
    ),
    approvals: {
      answer() {
        return false;
      },
    },
  };
  const route = (id: string, text: string) =>
    (SlackBridge.prototype as any).route.call(context, {
      id,
      channel: 'D',
      root: 'root',
      text,
      target: store.binding('D', 'root') ?? null,
    });
  return { store, delivered, adapter, route, discussions, goal, nativeCalls, context };
}
test('status followed by unknown failure details queues discussion and never delivers to main', async () => {
  const { store, delivered, route } = setup();
  await route('status', 'Hey, how’s it going?');
  assert.equal(delivered.length, 0);
  await route('followup', "What's failing?");
  assert.equal(delivered.length, 0);
  assert.equal(
    (store.db.prepare('SELECT text FROM discussion_jobs').get() as any).text,
    "What's failing?",
  );
  assert.match(store.conversation('D', 'root', 'original')!.answer, /18 passed, 2 failed/);
  store.close();
});
test('known failure names stay observational and a later instruction keeps their referent', async () => {
  const { store, delivered, route } = setup(
    'Tests: 2 failed, 18 passed, 20 total\nFAIL reconnect.browser.test.ts',
  );
  await route('failure', "What's failing?");
  assert.equal(delivered.length, 0);
  await route('instruction', 'Can you tell Codex to fix those first?');
  assert.match(delivered[0], /reconnect.browser.test.ts/);
  assert.equal(delivered.length, 1);
  store.close();
});
test('delivery is never acknowledged while acceptance is pending or after an RPC failure', async () => {
  const { store, adapter, route } = setup();
  let accept: () => void = () => {};
  adapter.deliver = async () => {
    await new Promise<void>((resolve) => {
      accept = resolve;
    });
    return { mode: 'steered', turnId: 'same-turn' };
  };
  const pending = route('delayed', 'Prioritize latency.');
  await new Promise((r) => setImmediate(r));
  assert.equal(store.outgoing().length, 0);
  accept();
  await pending;
  assert.equal(store.outgoing().length, 1);
  adapter.deliver = async () => {
    throw Error('turn precondition failed');
  };
  await assert.rejects(route('failed', 'Try another approach.'));
  assert.ok(!store.outgoing().some((r) => r.id === 'delivered:failed'));
  store.close();
});

test('a casual yes cannot turn an old proposal into execution while a native approval is pending', async () => {
  const { store, delivered, route } = setup();
  store.db
    .prepare('INSERT INTO discussions VALUES(?,?,?,?,?,?,?)')
    .run('D', 'root', 'original', null, 'context-snapshot', 'Run a benchmark', Date.now());
  store.db
    .prepare('INSERT INTO approvals VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(
      'token',
      'generation',
      '1',
      'original',
      'D',
      'root',
      'item/commandExecution/requestApproval',
      '{}',
      'pending',
      Date.now() + 60000,
    );
  await route('yes-while-blocked', 'yes');
  assert.equal(delivered.length, 0);
  assert.equal((store.db.prepare('SELECT status FROM approvals').get() as any).status, 'pending');
  store.close();
});

test('a quoted project and an old agent update cannot reopen session selection in a bound thread', async () => {
  const { store, route, delivered } = setup();
  try {
    await route('recall', 'Do you remember saying: Vendra · Codex, working on AgentLane?');
    assert.equal(store.binding('D', 'root'), 'original');
    assert.equal(
      (store.db.prepare('SELECT main FROM discussion_jobs WHERE id=?').get('recall') as any).main,
      'original',
    );
    assert.equal(delivered.length, 0);
  } finally {
    store.close();
  }
});

test('a direct goal resume request changes native state without a fork or ordinary turn', async () => {
  const f = setup();
  try {
    await f.route('goal', 'Can you resume the goal?');
    assert.equal(f.goal.status, 'active');
    assert.equal(f.delivered.length, 0);
    assert.equal(
      (f.store.db.prepare('SELECT count(*) AS n FROM discussion_jobs').get() as any).n,
      0,
    );
    assert.equal(
      (f.store.db.prepare('SELECT kind FROM control_actions').get() as any).kind,
      'goal_resume',
    );
    assert.match(f.store.outgoing().at(-1).text, /native goal is active/);
  } finally {
    f.store.close();
  }
});
test('Yes please confirms a native goal proposal once instead of asking again', async () => {
  const f = setup();
  try {
    f.discussions.handoffs.offer('D', 'root', 'original', '/goal resume');
    await f.route('polite', 'Yes please');
    await f.route('repeat', 'Yes');
    assert.equal(f.goal.status, 'active');
    assert.equal(f.nativeCalls.filter((c) => c.method === 'thread/goal/set').length, 1);
    assert.equal(f.delivered.length, 0);
    assert.equal(f.discussions.handoffs.latest('D', 'root', 'original').state, 'delivered');
    assert.equal(
      (f.store.db.prepare('SELECT count(*) AS n FROM discussion_jobs').get() as any).n,
      0,
    );
  } finally {
    f.store.close();
  }
});
test('confirmed handoff delivers the canonical instruction, not raw assent or UI boilerplate', async () => {
  const f = setup();
  try {
    f.discussions.handoffs.offer(
      'D',
      'root',
      'original',
      'Validate the migration without changing constraints.',
    );
    await f.route('confirm', 'Yes please');
    await f.route('repeat', 'Yes');
    assert.equal(f.delivered.length, 1);
    assert.match(f.delivered[0], /Validate the migration without changing constraints/);
    assert.doesNotMatch(f.delivered[0], /Yes please|human-visible proposed instruction/);
  } finally {
    f.store.close();
  }
});

test('late native text cannot become work in a controllable main session', async () => {
  const f = setup();
  try {
    f.context.approvals = new Approvals(f.store, { connected: true } as any);
    f.store.db
      .prepare('INSERT INTO native_roots VALUES(?,?,?,?)')
      .run('D', 'root', 'original', 'closed-token');
    await f.route('late-answer', 'Run the tests instead.');
    assert.equal(f.delivered.length, 0);
    assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM discussion_jobs').get()?.n, 0);
    assert.ok(f.store.outgoing().some((r) => /no longer answerable/.test(r.text)));
  } finally {
    f.store.close();
  }
});
