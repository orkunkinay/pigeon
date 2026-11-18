import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store.js';
import { Selectors } from '../src/transports/slack/selectors.js';
import { internalPurpose } from '../src/core/session-visibility.js';
import { HumanCommunication } from '../src/agent/coordinator.js';
import { SlackBridge } from '../src/transports/slack/bridge.js';
import { Voice } from '../src/conversation/voice.js';
const signal = () => new AbortController().signal;
test('proactive notifications bind their own thread and journal their exact update', async () => {
  const store = new Store(':memory:');
  try {
    const human = new HumanCommunication(
      store,
      () => new Voice(),
      () => ({ connected: true, paired: true, runtime: true }),
      async () => ({ project: 'Vendra' }),
      () => 'D',
      async () => '1.0',
    );
    await human.call(
      {
        name: 'pigeon_notify_human',
        session: 'main',
        arguments: { message: 'ORK-63 is Done; validation remains pending.' },
      },
      signal(),
    );
    assert.equal(store.binding('D', '1.0'), 'main');
    assert.match(
      store.conversations.context('D', '1.0', 'main', 'What did you say about ORK-63?'),
      /ORK-63 is Done/,
    );
    // Repair does not undo an intentional later selection.
    store.bind('D', '1.0', 'other');
    human.repairBindings();
    assert.equal(store.binding('D', '1.0'), 'other');
  } finally {
    store.close();
  }
});
test('exact recorded notification provenance repairs an old unbound thread without starting runtime work', () => {
  const store = new Store(':memory:');
  try {
    store.db.exec(
      'CREATE TABLE human_requests(id TEXT PRIMARY KEY,session TEXT,tool TEXT,request_key TEXT,status TEXT,channel TEXT,root TEXT,response TEXT,expires INTEGER,created INTEGER)',
    );
    store.db
      .prepare('INSERT INTO human_requests VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(
        'id',
        'main',
        'pigeon_notify_human',
        'key',
        'delivered',
        'D',
        'root',
        null,
        9999999999999,
        20,
      );
    new HumanCommunication(
      store,
      () => new Voice(),
      () => ({ connected: false, paired: true, runtime: false }),
      async () => {
        throw Error('No runtime calls');
      },
      () => undefined,
      async () => {
        throw Error('No Slack calls');
      },
    );
    assert.equal(store.binding('D', 'root'), 'main');
  } finally {
    store.close();
  }
});
test('bounded journal retrieves root and relevant old statement, excludes other sessions and undelivered posts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pigeon-journal-'));
  const path = join(dir, 'state.sqlite');
  let store = new Store(path);
  try {
    store.bind('D', 'root', 'main');
    store.conversations.record({
      id: 'anchor',
      channel: 'D',
      root: 'root',
      session: 'main',
      source: 'main',
      text: 'Docker validation, marker ANCHOR-19',
      ts: 'root',
      state: 'delivered',
      created: 1,
    });
    store.conversations.record({
      id: 'old',
      channel: 'D',
      root: 'root',
      session: 'main',
      source: 'main',
      text: 'Database listeners still need an exposure check.',
      state: 'delivered',
      created: 2,
    });
    for (let i = 0; i < 30; i++)
      store.conversations.record({
        id: `noise-${i}`,
        channel: 'D',
        root: 'root',
        session: 'main',
        source: 'human',
        text: 'Ordinary later discussion ' + i,
        created: i + 3,
      });
    store.post('not-sent', 'D', 'root', 'I deployed it.');
    store.conversations.record({
      id: 'wrong',
      channel: 'D',
      root: 'root',
      session: 'other',
      source: 'main',
      text: 'PRIVATE-OTHER-SESSION',
      state: 'delivered',
    });
    store.close();
    store = new Store(path);
    const context = store.conversations.context(
      'D',
      'root',
      'main',
      'Do you remember the database exposure check?',
      1500,
    );
    assert.ok(context.length <= 1500);
    assert.match(context, /ANCHOR-19/);
    assert.match(context, /Database listeners/);
    assert.doesNotMatch(context, /deployed|PRIVATE-OTHER/);
    assert.ok(JSON.parse(context).length > 0);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
test('journal preserves an old root under pruning and escapes within the actual context budget', () => {
  const store = new Store(':memory:');
  try {
    store.bind('D', 'root', 'main');
    store.conversations.record({
      id: 'root',
      channel: 'D',
      root: 'root',
      session: 'main',
      source: 'main',
      text: 'ORIGINAL-ROOT',
      ts: 'root',
      state: 'delivered',
      created: 1,
    });
    for (let i = 0; i < 300; i++)
      store.conversations.record({
        id: `m${i}`,
        channel: 'D',
        root: 'root',
        session: 'main',
        source: 'human',
        text: '"\\\n'.repeat(3000),
        created: i + 2,
      });
    const context = store.conversations.context('D', 'root', 'main', 'original', 1500);
    assert.ok(context.length <= 1500);
    assert.match(context, /ORIGINAL-ROOT/);
    assert.ok(JSON.parse(context));
    assert.ok(
      (store.db.prepare('SELECT count(*) AS n FROM conversation_events').get() as any).n <= 257,
    );
  } finally {
    store.close();
  }
});
test('selector is one-use, scoped, project grouped, and replaced by a durable edit after connection', () => {
  const store = new Store(':memory:');
  const selectors = new Selectors(store);
  const base = {
    project: 'Vendra',
    cwd: '/Vendra',
    name: 'task',
    source: 'cli',
    status: 'active',
    updatedAt: 1,
  };
  try {
    const id = selectors.create(
      'D',
      'root',
      [
        { ...base, id: 'one' },
        { ...base, id: 'two' },
        { ...base, id: 'three', project: 'Pigeon', cwd: '/pigeon' },
      ],
      'Choose',
    );
    const options = JSON.parse(
      (store.db.prepare('SELECT options FROM selectors').get() as any).options,
    );
    assert.equal(options.length, 2);
    assert.equal(options[0].project, '/Vendra');
    selectors.sent(id, 'selector.ts');
    assert.throws(() => selectors.resolve(id + ':0', 'WRONG', 'root'));
    const selected = selectors.resolve(id + ':1', 'D', 'root');
    assert.equal(selected.option.session, 'three');
    assert.throws(() => selectors.resolve(id + ':0', 'D', 'root'));
    store.enqueue('pending-question', 'D', 'root', 'Could you explain?');
    store.state('pending-question', 'awaiting_selection');
    selectors.connect(id, 'three', 'Connected to Pigeon.');
    assert.equal(store.binding('D', 'root'), 'three');
    assert.equal(store.queued()[0].id, 'pending-question');
    assert.throws(() => selectors.connect(id, 'three', 'Duplicate'));
    assert.equal(selectors.edits()[0].ts, 'selector.ts');
    assert.equal(selectors.edits()[0].text, 'Connected to Pigeon.');
    selectors.edit('expired:selector.ts', 'D', 'selector.ts', 'Expired');
    assert.equal(selectors.edits().length, 1);
    assert.throws(() => selectors.resolve(id + ':0', 'D', 'root'));
  } finally {
    store.close();
  }
});
test('a newer selector invalidates an in-flight older selection and late edit receipts remain durable', () => {
  const store = new Store(':memory:');
  const selectors = new Selectors(store);
  try {
    const session = {
      id: 'one',
      cwd: '/one',
      project: 'one',
      name: 'one',
      source: 'cli',
      status: 'idle',
      updatedAt: 1,
    };
    const old = selectors.create('D', 'root', [session], 'Choose');
    selectors.resolve(old + ':0', 'D', 'root');
    selectors.create('D', 'root', [session], 'Choose again');
    assert.throws(() => selectors.finish(old, 'Wrong connection'));
    selectors.sent(old, 'old.ts');
    assert.equal(selectors.edits()[0].ts, 'old.ts');
  } finally {
    store.close();
  }
});
test('internal purposes and legacy temp fixtures are hidden without hiding ordinary projects or user forks', () => {
  assert.equal(
    internalPurpose({ id: 'fork', cwd: '/work', threadSource: 'pigeon-discussion' }),
    'discussion',
  );
  assert.equal(
    internalPurpose({ id: 'old', cwd: join(tmpdir(), 'pigeon-fork-proof-abc') }),
    'legacy-test',
  );
  assert.equal(internalPurpose({ id: 'user', cwd: '/work/pigeon-fork-proof-abc' }), undefined);
  assert.equal(internalPurpose({ id: 'user-fork', cwd: '/work/real-project' }), undefined);
  const store = new Store(':memory:');
  try {
    store.conversations.internal('fork', 'discussion', 'main');
    assert.equal(store.conversations.isInternal('fork'), true);
  } finally {
    store.close();
  }
});

test('switching sessions invalidates a former proposal even when switching back later', () => {
  const store = new Store(':memory:');
  try {
    store.bind('D', 'root', 'first');
    store.db.exec('CREATE TABLE discussions(channel TEXT,root TEXT,proposal TEXT)');
    store.db
      .prepare('INSERT INTO discussions VALUES(?,?,?)')
      .run('D', 'root', 'Deploy the old plan');
    store.bind('D', 'root', 'second');
    store.bind('D', 'root', 'first');
    assert.equal(
      (store.db.prepare('SELECT proposal FROM discussions').get() as any).proposal,
      null,
    );
  } finally {
    store.close();
  }
});

test('suppressed approval output is never remembered as a delivered message', () => {
  const store = new Store(':memory:');
  try {
    store.bind('D', 'root', 'main');
    store.post('approval:expired', 'D', 'root', 'A cancelled command approval.');
    store.discard('approval:expired');
    assert.doesNotMatch(
      store.conversations.context('D', 'root', 'main', 'command approval'),
      /cancelled command/,
    );
    assert.equal(store.outgoing().length, 0);
  } finally {
    store.close();
  }
});

test('history backfill never overwrites a current selector lifecycle confirmation', async () => {
  const store = new Store(':memory:');
  const selectors = new Selectors(store);
  try {
    store.bind('D', 'root', 'main');
    const id = selectors.create('D', 'root', [], 'Choose');
    selectors.sent(id, 'known.ts');
    const context = {
      store,
      selectors,
      config: { dmChannel: 'D', userId: 'HUMAN' },
      botUser: 'BOT',
      nextHistoryAt: 0,
      app: {
        client: {
          conversations: {
            async replies() {
              return {
                messages: [
                  {
                    user: 'BOT',
                    ts: 'known.ts',
                    text: 'Choose',
                    blocks: [{ accessory: { action_id: 'session_select' } }],
                  },
                ],
              };
            },
          },
        },
      },
    };
    await (SlackBridge.prototype as any).hydrate.call(context, 'D', 'root', 'main');
    assert.equal(selectors.edits().length, 0);
  } finally {
    store.close();
  }
});
