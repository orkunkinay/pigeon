import { SlackIngress } from '../src/transports/slack/ingress.js';
import { Selectors } from '../src/transports/slack/selectors.js';
import { Voice } from '../src/conversation/voice.js';
import { HumanCommunication } from '../src/agent/coordinator.js';
import { Approvals } from '../src/approvals.js';
import { Discussions } from '../src/core/discussions.js';
import { Observation } from '../src/core/observation.js';
import { MainController } from '../src/core/controller.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { SlackBridge } from '../src/transports/slack/bridge.js';

function fixture(path = ':memory:') {
  const store = new Store(path);
  const bridge: any = Object.create(SlackBridge.prototype);
  const voice = new Voice();
  const rpc: any = { connected: false };
  const adapter: any = { rpc };
  const recovery: any = {};
  const config = { teamId: 'T', userId: 'U', codexBin: 'codex' };
  const unavailable = async (): Promise<never> => {
    throw Error('unexpected network access');
  };
  Object.assign(bridge, {
    config,
    store,
    voice,
    rpc,
    adapter,
    recovery,
    ingress: new SlackIngress(config, store, () => rpc.connected),
    approvals: new Approvals(store, rpc, () => voice),
    human: new HumanCommunication(
      store,
      () => voice,
      () => ({ connected: false, paired: true, runtime: false }),
      unavailable,
      () => undefined,
      unavailable,
    ),
    selectors: new Selectors(store),
    discussions: new Discussions(store, rpc, new Observation(store, adapter), () => voice),
    controller: new MainController(store, adapter, recovery, () => false),
  });
  const event = (text: string, id = 'e') =>
    bridge.ingress.receive({
      team_id: 'T',
      event_id: id,
      event: {
        type: 'message',
        user: 'U',
        channel: 'D',
        channel_type: 'im',
        thread_ts: 'root',
        ts: '1',
        text,
      },
    });
  const online = () =>
    Object.defineProperty(bridge.rpc, 'connected', { value: true, configurable: true });
  const drain = () => bridge.drainInbox();
  return { store, bridge, event, online, drain };
}
test('offline human request is answered locally once even on Slack redelivery', async () => {
  const { store, event, drain } = fixture();
  store.bind('D', 'root', 'original');
  store.db
    .prepare(
      "INSERT INTO human_requests VALUES('req','original','pigeon_ask_human','key','pending','D','root',NULL,?,?)",
    )
    .run(Date.now() + 60000, Date.now());
  store.db.exec("INSERT INTO human_roots VALUES('D','root','original','req')");
  event('answer');
  await drain();
  event('answer');
  await drain();
  assert.deepEqual(
    store.outgoing().map((r) => r.id),
    ['human-reply:req'],
  );
  assert.equal(store.queued().length, 0);
  assert.equal(store.db.prepare('SELECT response FROM human_requests').get()?.response, 'answer');
  store.close();
});
test('sessions survives a transport loss during discovery and returns idle and active choices once', async () => {
  const { store, bridge, event, online, drain } = fixture();
  online();
  bridge.recovery.sessions = async () => {
    throw Error('socket closed');
  };
  event('sessions');
  await drain();
  assert.equal(store.queued().length, 1);
  assert.deepEqual(
    store.outgoing().map((r) => r.id),
    ['queued:e'],
  );
  bridge.recovery.sessions = async () =>
    ['active', 'idle'].map((status) => ({
      id: status,
      project: status,
      cwd: status,
      name: status,
      status,
    }));
  await drain();
  event('sessions');
  await drain();
  assert.equal(store.outgoing().length, 1);
  assert.match(store.outgoing()[0].blocks, /active/);
  assert.match(store.outgoing()[0].blocks, /idle/);
  store.close();
});
test('offline instruction retains its target across restart and a switch cannot redirect it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pigeon-inbox-'));
  try {
    const path = join(dir, 'db');
    const a = fixture(path);
    a.store.bind('D', 'root', 'original');
    a.event('Implement caching');
    await a.drain();
    await a.drain();
    assert.equal(a.store.outgoing().length, 1);
    a.store.close();
    const b = fixture(path);
    assert.equal(b.store.queued()[0].target, 'original');
    b.store.bind('D', 'root', 'other');
    b.online();
    await b.drain();
    assert.equal(b.store.db.prepare('SELECT status FROM inbox').get()?.status, 'failed');
    assert.equal(b.store.db.prepare('SELECT count(*) n FROM control_actions').get()?.n, 0);
    assert.match(b.store.outgoing()[0].text, /changed sessions/);
    b.store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('reconnect delivers only once and never retries an uncertain dispatch', async () => {
  for (const uncertain of [false, true]) {
    const { store, bridge, event, online, drain } = fixture();
    store.bind('D', 'root', 'original');
    const text = 'Please implement caching';
    event(text);
    await drain();
    let calls = 0;
    bridge.recovery.bound = async (id: string) => ({ id, project: 'app', status: 'idle' });
    bridge.adapter.deliver = async (id: string) => {
      calls++;
      assert.equal(id, 'original');
      if (uncertain) throw Error('lost receipt');
      return { mode: 'started' };
    };
    online();
    await drain();
    event(text);
    await drain();
    assert.equal(calls, 1);
    assert.equal(
      store.db.prepare('SELECT status FROM inbox').get()?.status,
      uncertain ? 'uncertain' : 'done',
    );
    assert.deepEqual(
      store.outgoing().map((r) => r.id),
      [uncertain ? 'error:e' : 'delivered:e'],
    );
    store.close();
  }
});
test('project selection exposes both loaded and saved sessions beyond the first page', () => {
  const { store, bridge } = fixture();
  const sessions = Array.from({ length: 21 }, (_, i) => ({
    id: String(i),
    project: 'app',
    name: 'task',
    cwd: '/app',
    status: i ? 'saved' : 'idle',
  }));
  const selectors = bridge.selectors;
  const id = selectors.create('D', 'root', sessions, 'choose');
  const group = selectors.resolve(id + ':0', 'D', 'root').option;
  assert.match(group.label, /1 idle, 20 saved/);
  const first = selectors.create('D', 'root', sessions, 'choose', group.project);
  const more = selectors.resolve(first + ':20', 'D', 'root').option;
  const last = selectors.create('D', 'root', sessions, 'choose', more.project, more.offset);
  assert.equal(selectors.resolve(last + ':0', 'D', 'root').option.session, '20');
  store.close();
});

test('an expired offline message produces only the expiration notice and no later dispatch', async () => {
  const { store, event, drain, online } = fixture();
  event('Please implement caching');
  await drain();
  store.db.exec('UPDATE inbox SET created=1');
  online();
  await drain();
  assert.deepEqual(
    store.outgoing().map((r) => r.id),
    ['expired:e'],
  );
  assert.equal(store.db.prepare('SELECT text FROM inbox').get()?.text, null);
  store.close();
});
test('a binding changed during discovery cannot be overwritten by the original route', async () => {
  const { store, bridge, event, drain, online } = fixture();
  store.bind('D', 'root', 'original');
  bridge.recovery.bound = async () => {
    store.bind('D', 'root', 'other');
    return { id: 'original', status: 'idle' };
  };
  online();
  event('Please implement caching');
  await drain();
  assert.equal(store.binding('D', 'root'), 'other');
  assert.equal(store.db.prepare('SELECT status FROM inbox').get()?.status, 'failed');
  store.close();
});
