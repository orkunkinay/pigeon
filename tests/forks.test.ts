import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Voice } from '../src/conversation/voice.js';
import { Discussions } from '../src/core/discussions.js';
import { classify } from '../src/router.js';
test('questions and hypothetical alternatives never classify as main instructions', () => {
  for (const question of [
    'Why are you using Playwright?',
    'Would CDP be faster?',
    'Maybe we should switch to SQLite.',
    "Why didn't you run the tests?",
    'Do you think this architecture is good?',
    'Could we try a different architecture?',
  ])
    assert.equal(classify(question), 'discuss');
  for (const instruction of [
    'Focus on latency instead.',
    'Commit the changes.',
    'Run the tests.',
    'Tell Codex to benchmark CDP too.',
  ])
    assert.equal(classify(instruction), 'instruction');
  assert.equal(classify('Stop the tests.'), 'interrupt');
  assert.equal(classify('Continue working on AgentLane.'), 'resume');
});

test('an unverified runtime fails closed without creating a fork or touching main', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pigeon-gate-'));
  const store = new Store(':memory:');
  const calls: string[] = [];
  const rpc = {
    connected: true,
    version: '0.999.0',
    async call(method: string) {
      calls.push(method);
      throw Error('Must not call runtime');
    },
  };
  const manager = new Discussions(store, rpc as any, {} as any, () => new Voice(), root);
  store.bind('D', 'root', 'main');
  try {
    manager.enqueue({ id: 'question', channel: 'D', root: 'root', text: 'Would CDP help?' }, {
      id: 'main',
    } as any);
    await manager.tick();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(calls, []);
    assert.equal(
      (store.db.prepare('SELECT status FROM discussion_jobs').get() as any).status,
      'failed',
    );
    assert.match(store.outgoing()[0].text, /didn’t send this question to main/);
  } finally {
    await manager.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('bounded discussion memory survives a real reopen and clears on project change', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pigeon-memory-'));
  const db = join(root, 'state.sqlite');
  let store = new Store(db);
  let manager = new Discussions(
    store,
    { connected: false } as any,
    {} as any,
    () => new Voice(),
    root,
  );
  try {
    store.bind('D', 'root', 'main');
    store.db
      .prepare('INSERT INTO discussion_history VALUES(?,?,?,?,?,?,?)')
      .run(
        'exchange',
        'D',
        'root',
        'main',
        'Would CDP help?',
        'Compare equivalent runs.',
        Date.now(),
      );
    await manager.close();
    store.close();
    store = new Store(db);
    manager = new Discussions(
      store,
      { connected: false } as any,
      {} as any,
      () => new Voice(),
      root,
    );
    assert.equal(
      (store.db.prepare('SELECT count(*) AS n FROM discussion_history').get() as any).n,
      1,
    );
    store.bind('D', 'root', 'another-project');
    assert.equal(
      (store.db.prepare('SELECT count(*) AS n FROM discussion_history').get() as any).n,
      0,
    );
  } finally {
    await manager.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
test('discussion reuses its branch, supplies fresh facts, hides external tools, and never calls main', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pigeon-fork-unit-'));
  const store = new Store(':memory:');
  store.bind('D', 'root', 'main');
  const calls: any[] = [];
  let manager: Discussions;
  let turn = 0;
  let facts = 'Main is running test 1';
  const rpc = {
    connected: true,
    version: '0.170.0',
    send(value: any) {
      calls.push(value);
    },
    async call(method: string, params: any) {
      calls.push({ method, params });
      if (method === 'config/read') return { config: { mcp_servers: { pigeon: {} } } };
      if (method === 'thread/fork')
        return {
          thread: { id: 'fork', status: { type: 'idle' } },
          sandbox: { type: 'readOnly', networkAccess: false },
          approvalPolicy: 'never',
        };
      if (method === 'mcpServerStatus/list') return { data: [] };
      if (method === 'thread/read') return { thread: { id: 'fork', status: { type: 'idle' } } };
      if (method === 'turn/start') {
        const id = `turn-${++turn}`;
        queueMicrotask(() => {
          manager.handle({
            method: 'item/completed',
            params: {
              threadId: 'fork',
              turnId: id,
              item: {
                type: 'agentMessage',
                text: JSON.stringify({
                  reply: 'CDP needs equivalent-condition benchmarks.',
                  proposed_instruction: 'Benchmark CDP against Playwright.',
                }),
              },
            },
          });
          manager.handle({
            method: 'turn/completed',
            params: { threadId: 'fork', turn: { id, status: 'completed' } },
          });
        });
        return { turn: { id } };
      }
      throw Error(`Unexpected method ${method}`);
    },
  };
  const observation = {
    async context() {
      return { boundary: 'completed-main-turn', facts };
    },
  };
  manager = new Discussions(store, rpc as any, observation as any, () => new Voice(), dir);
  const session = {
    id: 'main',
    project: 'AgentLane',
    cwd: '/app',
    name: 'AgentLane',
    source: 'cli',
    status: 'active',
    updatedAt: 1,
  };
  const done = async () => {
    for (let n = 0; n < 100; n++) {
      if (
        (
          store.db
            .prepare("SELECT count(*) AS n FROM discussion_jobs WHERE status='done'")
            .get() as any
        ).n === turn &&
        turn
      )
        return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw Error('No discussion result');
  };
  try {
    manager.enqueue(
      { id: 'first', channel: 'D', root: 'root', text: 'Would CDP be faster?' },
      session,
    );
    await manager.tick();
    await done();
    facts = 'Main is running test 2';
    manager.enqueue(
      { id: 'second', channel: 'D', root: 'root', text: 'What about that approach?' },
      session,
    );
    await manager.tick();
    for (
      let n = 0;
      n < 100 &&
      (
        store.db
          .prepare("SELECT count(*) AS n FROM discussion_jobs WHERE status='done'")
          .get() as any
      ).n < 2;
      n++
    )
      await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls.filter((c) => c.method === 'thread/fork').length, 1);
    assert.equal(calls.filter((c) => c.method === 'turn/start').length, 2);
    assert.ok(
      calls
        .filter((c) => c.method === 'turn/start')
        .every((c) => c.params.threadId === 'fork' && c.params.sandboxPolicy.type === 'readOnly'),
    );
    assert.ok(
      !calls.some((c) => ['turn/steer', 'turn/interrupt', 'thread/resume'].includes(c.method)),
    );
    assert.match(
      calls.filter((c) => c.method === 'turn/start')[1].params.input[0].text,
      /Main is running test 2/,
    );
    assert.match(store.outgoing()[0].text, /Benchmark CDP against Playwright/);
    const config = calls.find((c) => c.method === 'thread/fork').params.config;
    assert.equal(config['mcp.enabled'], false);
    assert.equal(config['features.shell_tool'], false);
    assert.equal(config['features.hooks'], false);
    assert.equal(
      manager.handle({
        id: 'approval',
        method: 'item/commandExecution/requestApproval',
        params: { threadId: 'fork' },
      }),
      true,
    );
    assert.equal(calls.at(-1).error.code, -32000);
  } finally {
    await manager.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a persisted branch is never reused without a current-connection subscription', async () => {
  const store = new Store(':memory:');
  const root = await mkdtemp(join(tmpdir(), 'pigeon-branch-restart-'));
  const calls: string[] = [];
  const rpc = {
    connected: true,
    version: '0.170.0',
    async call(method: string, p: any) {
      calls.push(method);
      if (method === 'thread/unsubscribe') return {};
      if (method === 'config/read') return { config: {} };
      if (method === 'thread/start')
        return {
          thread: { id: 'new-fork', status: { type: 'idle' } },
          sandbox: { type: 'readOnly', networkAccess: false },
          approvalPolicy: 'never',
        };
      if (method === 'mcpServerStatus/list') return { data: [] };
      if (method === 'turn/start') throw Error('End probe after fresh branch creation');
      throw Error('Unexpected API ' + method);
    },
  };
  const observation = {
    async context() {
      return { facts: 'Main is idle', thread: { status: { type: 'idle' } } };
    },
  };
  const manager = new Discussions(store, rpc as any, observation as any, () => new Voice(), root);
  store.bind('D', 'root', 'main');
  store.db
    .prepare('INSERT INTO discussions VALUES(?,?,?,?,?,?,?)')
    .run('D', 'root', 'main', 'old-fork', 'context-snapshot', null, Date.now());
  try {
    manager.enqueue(
      { id: 'question', channel: 'D', root: 'root', text: 'What was the original update?' },
      {
        id: 'main',
        cwd: '/project',
        project: 'project',
        name: 'main',
        status: 'idle',
        source: 'cli',
        updatedAt: 0,
      },
    );
    await manager.tick();
    for (let n = 0; n < 50 && !calls.includes('turn/start'); n++)
      await new Promise((r) => setTimeout(r, 5));
    assert.ok(calls.indexOf('thread/unsubscribe') < calls.indexOf('thread/start'));
    assert.ok(!calls.includes('thread/read'));
    assert.equal((store.db.prepare('SELECT fork FROM discussions').get() as any).fork, 'new-fork');
  } finally {
    await manager.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('0.179.0 never reuses branches that failed isolation or external resource checks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pigeon-isolation-'));
  const store = new Store(':memory:');
  store.bind('D', 'question', 'main');
  const retired: string[] = [];
  const checkedCatalogs: string[] = [];
  let created = 0,
    started = 0;
  const rpc = {
    connected: true,
    version: '0.179.0',
    async call(method: string, p: any) {
      if (method === 'config/read') return { config: {} };
      if (method === 'thread/start') {
        for (const name of [
          'shell_tool',
          'image_generation',
          'view_image',
          'browser_use',
          'in_app_browser',
          'tool_suggest',
        ])
          assert.equal(p.config['features.' + name], false);
        created++;
        return {
          cwd: created === 3 ? root : p.cwd,
          thread: { id: 'branch' + created, ephemeral: created !== 2, status: { type: 'idle' } },
          approvalPolicy: 'never',
          sandbox: { type: 'readOnly', networkAccess: created === 1 },
        };
      }
      if (method === 'mcpServerStatus/list') {
        checkedCatalogs.push(p.threadId);
        return { data: [{ tools: {}, resources: [{ name: 'private' }] }] };
      }
      if (method === 'thread/unsubscribe') {
        retired.push(p.threadId);
        return {};
      }
      if (method === 'turn/start') started++;
      throw Error('Unexpected call ' + method);
    },
  };
  const manager = new Discussions(
    store,
    rpc as any,
    { context: async () => ({ facts: 'Fixture' }) } as any,
    () => new Voice(),
    root,
  );
  try {
    for (const id of ['one', 'two', 'three', 'four']) {
      manager.enqueue({ id, channel: 'D', root: 'question', text: 'What happened?' }, {
        id: 'main',
      } as any);
      await manager.tick();
      for (
        let n = 0;
        n < 100 && store.db.prepare("SELECT 1 FROM discussion_jobs WHERE status='running'").get();
        n++
      )
        await new Promise((r) => setTimeout(r, 5));
    }
    assert.deepEqual(retired, ['branch1', 'branch2', 'branch3', 'branch4']);
    assert.deepEqual(checkedCatalogs, ['branch4']);
    assert.equal(started, 0);
    assert.equal(store.db.prepare('SELECT fork FROM discussions').get()?.fork, null);
  } finally {
    await manager.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
