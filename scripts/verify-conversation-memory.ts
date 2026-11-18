import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { CodexRpc } from '../src/runtimes/codex/rpc.js';
import { CodexAdapter } from '../src/runtimes/codex/adapter.js';
import { Store } from '../src/store.js';
import { Observation } from '../src/core/observation.js';
import { Discussions, discussionRestrictions } from '../src/core/discussions.js';
import { Voice } from '../src/conversation/voice.js';
import { Selectors } from '../src/transports/slack/selectors.js';
import { readSecret } from '../src/security/keychain.js';
import { slackLogger } from '../src/log.js';
import { WebClient } from '@slack/web-api';
if (!process.argv.includes('--run'))
  throw Error('Pass --run to use the disposable native sessions and exact private Slack fixtures.');
const state = JSON.parse(await readFile('/tmp/pigeon-conversation-state.json', 'utf8'));
const dir = await mkdtemp(join(tmpdir(), 'pigeon-memory-driver-')),
  path = join(dir, 'state.sqlite');
const slack = new WebClient(await readSecret('bot'), {
  logger: slackLogger,
  timeout: 10000,
  retryConfig: { retries: 0 },
});
let store = new Store(path),
  rpc = new CodexRpc();
await rpc.connect();
let manager: Discussions;
const setup = () => {
  const adapter = new CodexAdapter(rpc);
  const observation = new Observation(store, adapter);
  manager = new Discussions(store, rpc, observation, () => new Voice(), dir);
  rpc.on('notification', (m) => {
    if (!manager.handle(m) && m.params?.threadId === state.main) observation.record(m);
  });
  rpc.on('request', (m) => manager.handle(m));
  return adapter;
};
let adapter = setup();
try {
  const session = (await adapter.sessions()).find((s) => s.id === state.main)!;
  assert.ok(session);
  const actual = await slack.conversations.replies({
    channel: state.channel,
    ts: state.root,
    limit: 1,
  });
  const root = actual.messages?.find((m) => m.ts === state.root);
  assert.ok(root?.text?.includes(state.marker));
  store.bind(state.channel, state.root, state.main);
  store.conversations.record({
    id: 'actual-root',
    channel: state.channel,
    root: state.root,
    session: state.main,
    source: 'main',
    text: root.text!,
    ts: state.root,
    state: 'delivered',
  });
  const ask = async (id: string, question: string) => {
    const context = store.conversations.context(state.channel, state.root, state.main, question);
    assert.ok(context.length <= 12000);
    manager.enqueue({ id, channel: state.channel, root: state.root, text: question }, session);
    await manager.tick();
    for (let n = 0; n < 480; n++) {
      const job = store.db.prepare('SELECT status FROM discussion_jobs WHERE id=?').get(id) as any;
      if (job.status === 'done') break;
      if (job.status === 'failed') throw Error('Discussion failed');
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(
      (store.db.prepare('SELECT status FROM discussion_jobs WHERE id=?').get(id) as any).status,
      'done',
    );
    const row = store.outgoing().find((r) => r.id === `discussion:${id}`);
    assert.ok(row?.text.includes(state.marker));
    const posted = await slack.chat.postMessage({
      channel: state.channel,
      thread_ts: state.root,
      text: `API/runtime test reply (synthetic question):\n${row.text}`,
      unfurl_links: false,
      unfurl_media: false,
    });
    store.sent(row.id, posted.ts);
    return context.length;
  };
  const first = await ask(
    'first',
    'Do you remember the notification at the top of this thread? What is its marker and next check? The quoted names Vendra, Codex and AgentLane do not request any session switch.',
  );
  await manager.close();
  await rpc.close();
  store.close();
  store = new Store(path);
  rpc = new CodexRpc();
  await rpc.connect();
  adapter = setup();
  const second = await ask('second', 'What was that original notification marker again?');
  assert.equal(store.binding(state.channel, state.root), state.main);
  const selectors = new Selectors(store);
  const candidates = await adapter.sessions();
  const chosen = candidates.find((s) => s.id === state.main)!;
  let other = candidates.find((s) => s.id === state.other);
  if (!other) {
    const cwd = await mkdtemp(join(tmpdir(), 'pigeon-other-user-'));
    const made = await rpc.call('thread/start', {
      cwd,
      sandbox: 'read-only',
      approvalPolicy: 'never',
      config: discussionRestrictions(
        (await rpc.call('config/read', { includeLayers: false })).config,
      ),
      threadSource: 'pigeon-conversation-proof',
    });
    other = {
      id: made.thread.id,
      cwd,
      project: cwd.split('/').at(-1)!,
      name: 'Other disposable session',
      status: 'idle',
      updatedAt: Date.now() / 1000,
      source: 'appServer',
    };
    state.other = other.id;
    await writeFile('/tmp/pigeon-conversation-state.json', JSON.stringify(state, null, 2));
  }
  const pending = 'pending-question';
  store.enqueue(
    pending,
    state.channel,
    state.selectorRoot,
    'Explain this session without changing main.',
  );
  store.state(pending, 'awaiting_selection');
  const id = selectors.create(
    state.channel,
    state.selectorRoot,
    [chosen, other],
    'API/runtime selector test: choose a session.',
  );
  const out = store.outgoing().find((r) => r.id === `selector:${id}`)!;
  const posted = await slack.chat.postMessage({
    channel: out.channel,
    thread_ts: out.root,
    text: out.text,
    blocks: JSON.parse(out.blocks),
  });
  assert.ok(posted.ts);
  selectors.sent(id, posted.ts!);
  const choice = selectors.resolve(`${id}:0`, state.channel, state.selectorRoot);
  assert.equal(choice.option.session, state.main);
  selectors.connect(id, state.main, 'Connected to the memory verification session.');
  assert.equal(store.queued()[0].id, pending);
  const edit = selectors.edits()[0];
  await slack.chat.update({ channel: edit.channel, ts: edit.ts, text: edit.text, blocks: [] });
  selectors.edited(edit.id);
  const back = await slack.conversations.replies({
    channel: state.channel,
    ts: state.selectorRoot,
    limit: 15,
  });
  const replaced = back.messages?.find((m) => m.ts === posted.ts);
  assert.equal(replaced?.text, edit.text);
  assert.ok(!replaced?.blocks?.some((b: any) => b.accessory?.action_id?.startsWith('session_')));
  assert.throws(() => selectors.resolve(`${id}:0`, state.channel, state.selectorRoot));
  const evidence = {
    date: new Date().toISOString(),
    runtime: rpc.version,
    realCodexReasoning: true,
    actualSlackNotificationRead: true,
    notificationMarkerRecalled: true,
    followupAfterLocalDatabaseAndRuntimeClientRestart: true,
    contextCharacters: [first, second],
    contextBudget: 12000,
    mainSessionBindingPreserved: true,
    actualSlackSelectorReplaced: true,
    pendingQuestionRequeuedOnce: true,
    staleSelectionRejected: true,
    inputSource:
      'Synthetic questions and selection in an isolated Store; real Codex runtime and Slack API. Browser bridge unavailable, so no authenticated human click claimed.',
  };
  await writeFile('docs/conversation-memory-proof.json', JSON.stringify(evidence, null, 2) + '\n');
  console.log(evidence);
} finally {
  await manager!.close();
  await rpc.close();
  store.close();
  await rm(dir, { recursive: true, force: true });
}
