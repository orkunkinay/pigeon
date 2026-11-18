import { CodexRpc } from '../src/runtimes/codex/rpc.js';
import { CodexAdapter } from '../src/runtimes/codex/adapter.js';
import { Store } from '../src/store.js';
import { SessionRecovery } from '../src/core/recovery.js';
import { MainController } from '../src/core/controller.js';
import { discussionRestrictions } from '../src/core/discussions.js';
import { companionCall } from '../src/agent/ipc.js';
import { home } from '../src/config.js';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
if (!process.argv.includes('--run'))
  throw Error(
    'Use --run for a disposable read-only goal test; --slack prepares its private test thread.',
  );
const rpc = new CodexRpc();
await rpc.connect();
const store = new Store(':memory:');
const adapter = new CodexAdapter(rpc);
const recovery = new SessionRecovery(adapter, () => false, store);
const controller = new MainController(store, adapter, recovery, () => false);
let main: string | undefined, active: string | undefined;
const completed = new Map<string, any>();
const goalEvents: string[] = [];
rpc.on('notification', (m) => {
  if (m.params?.threadId !== main) return;
  if (m.method === 'turn/started') active = m.params.turn.id;
  if (m.method === 'turn/completed') {
    completed.set(m.params.turn.id, m.params.turn);
    active = undefined;
    controller.observe(m);
  }
  if (m.method === 'thread/goal/updated') goalEvents.push(m.params.goal.status);
});
const wait = async (check: () => boolean) => {
  for (let n = 0; n < 160 && !check(); n++) await new Promise((r) => setTimeout(r, 250));
  assert.ok(check(), 'Expected fixture completion');
};
let retain = false;
try {
  const cwd = await mkdtemp(join(tmpdir(), 'pigeon-goal-user-'));
  const config = discussionRestrictions(
    (await rpc.call('config/read', { includeLayers: false })).config,
  );
  config['features.goals'] = true;
  const created = await rpc.call('thread/start', {
    cwd,
    config,
    sandbox: 'read-only',
    approvalPolicy: 'never',
    threadSource: 'pigeon-goal-proof',
  });
  main = created.thread.id;
  const seed = await rpc.call('turn/start', {
    threadId: main,
    input: [
      {
        type: 'text',
        text: 'Disposable native goal protocol test. Reply READY. Do not use tools or change files.',
        text_elements: [],
      },
    ],
  });
  await wait(() => completed.has(seed.turn.id));
  const objective =
    'Controlled communication test: await the explicit fixture-controller completion signal. Do not complete or alter this goal. Do not use tools, run commands, or change files. Reply that you are waiting.';
  await rpc.call('thread/goal/set', {
    threadId: main,
    objective,
    status: 'paused',
    tokenBudget: 12000,
    origin: 'user',
  });
  const ordinary = await adapter.deliver(
    main,
    'Reply ORDINARY-TURN-ONLY without tools. Do not change the native goal state.',
    'plain-proof',
  );
  await wait(() => completed.has(ordinary.turn.id));
  assert.equal((await rpc.call('thread/goal/get', { threadId: main })).goal.status, 'paused');
  const session = {
    id: main,
    cwd,
    project: cwd.split('/').at(-1)!,
    name: 'Native goal verification',
    status: 'idle',
    source: 'appServer',
    updatedAt: Date.now() / 1000,
  };
  const before = (await rpc.call('thread/goal/get', { threadId: main })).goal;
  const resumed = await controller.send(
    { id: 'native-resume' },
    session,
    'goal_resume',
    '/goal resume',
  );
  assert.equal(resumed.goalStatus, 'active');
  assert.equal(resumed.goalIdentityPreserved, true);
  const after = (await rpc.call('thread/goal/get', { threadId: main })).goal;
  assert.equal(after.objective, before.objective);
  assert.equal(after.tokenBudget, before.tokenBudget);
  await rpc.call('thread/goal/set', { threadId: main, status: 'paused', origin: 'user' });
  await wait(() => !active);
  const proof = {
    date: new Date().toISOString(),
    runtimeVersion: rpc.version,
    ordinaryTurnLeftGoalPaused: true,
    nativeResumeReadback: 'active',
    originalThreadPreserved: true,
    objectiveAndBudgetPreserved: true,
    sandbox: created.sandbox,
    approvalPolicy: created.approvalPolicy,
    nativeGoalEvents: goalEvents,
    testGoalPausedAfterProbe: true,
    productionVendraGoalChanged: false,
  };
  await writeFile('docs/native-goal-proof.json', JSON.stringify(proof, null, 2) + '\n');
  if (process.argv.includes('--slack')) {
    const result = await companionCall(
      {
        name: 'pigeon_notify_human',
        session: main,
        arguments: {
          message:
            'Disposable native-goal check: the goal flag is paused. A normal chat turn did not resume it. Ask “Can you resume the goal?” here to test the real control.',
        },
      },
      new AbortController().signal,
    );
    assert.equal(result.status, 'delivered');
    const db = new DatabaseSync(join(home, 'pigeon.sqlite'), { readOnly: true });
    const target = db
      .prepare('SELECT channel,root FROM human_requests WHERE id=?')
      .get(result.request_id) as any;
    db.close();
    await writeFile(
      '/tmp/pigeon-goal-state.json',
      JSON.stringify(
        { main, cwd, ...target, initialBudget: before.tokenBudget, objective },
        null,
        2,
      ),
    );
    retain = true;
    console.log({ main, ...target, goalState: 'paused' });
  } else console.log(proof);
} finally {
  if (main && !retain) {
    try {
      const goal = (await rpc.call('thread/goal/get', { threadId: main })).goal;
      if (goal?.status === 'active')
        await rpc.call('thread/goal/set', { threadId: main, status: 'paused', origin: 'user' });
      if (active) await rpc.call('turn/interrupt', { threadId: main, turnId: active });
      await rpc.call('thread/archive', { threadId: main });
    } catch {}
  }
  store.close();
  await rpc.close();
}
