import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Store } from '../src/store.js';
import { Approvals } from '../src/approvals.js';
import { authorized } from '../src/transports/slack/bridge.js';
function fixture() {
  const store = new Store(':memory:');
  store.bind('D1', 'origin', 'session');
  const sent: any[] = [];
  const rpc = Object.assign(new EventEmitter(), {
    connected: true,
    respond: (id: any, result: any) => sent.push({ id, result }),
  });
  const approvals = new Approvals(store, rpc as any);
  const receive = approvals.receive.bind(approvals);
  approvals.receive = (m) => {
    receive(m);
    const row = store.db
      .prepare('SELECT token FROM approvals ORDER BY rowid DESC LIMIT 1')
      .get() as any;
    if (row) approvals.posted(row.token, 'root');
  };
  return { store, sent, approvals };
}
const req = {
  id: 9,
  method: 'item/commandExecution/requestApproval',
  params: {
    threadId: 'session',
    turnId: 'turn',
    itemId: 'item',
    command: 'echo pigeon',
    cwd: '/proof',
    availableDecisions: ['accept', 'decline'],
  },
};
test('rejects wrong team, user, and public-channel commands', () => {
  const c = { teamId: 'T1', userId: 'U1', codexBin: 'codex' };
  assert.ok(authorized(c, 'T1', 'U1', 'D1'));
  for (const a of [
    ['T2', 'U1', 'D1'],
    ['T1', 'U2', 'D1'],
    ['T1', 'U1', 'C1'],
  ])
    assert.ok(!authorized(c, ...(a as [string, string, string])));
});
test('approval token is bound to conversation, one-use, and connection generation', () => {
  const { store, sent, approvals } = fixture();
  approvals.receive(req);
  const token = (store.outgoing()[0].blocks && JSON.parse(store.outgoing()[0].blocks))[1]
    .elements[0].value;
  assert.throws(() => approvals.resolve(token, 'D2', 'root', 'accept'));
  assert.throws(() => approvals.resolve(token, 'D1', 'other', 'accept'));
  approvals.resolve(token, 'D1', 'root', 'accept');
  assert.deepEqual(sent, [{ id: 9, result: { decision: 'accept' } }]);
  assert.throws(() => approvals.resolve(token, 'D1', 'root', 'accept'));
  approvals.receive({ ...req, id: 10 });
  const token2 = (
    store.db.prepare("SELECT token FROM approvals WHERE status='pending'").get() as any
  ).token;
  approvals.disconnect();
  assert.throws(() => approvals.resolve(token2, 'D1', 'root', 'accept'));
  store.close();
});
test('native resolution invalidates a Slack approval and unknown requests do not grant access', () => {
  const { store, sent, approvals } = fixture();
  approvals.receive(req);
  const token = (store.db.prepare('SELECT token FROM approvals').get() as any).token;
  approvals.resolved(9);
  assert.throws(() => approvals.resolve(token, 'D1', 'root', 'accept'));
  approvals.receive({ ...req, id: 11, method: 'item/permissions/requestApproval' });
  assert.equal(sent.length, 0);
  store.close();
});
test('additional permission grants cannot be approved remotely', () => {
  const { store, approvals } = fixture();
  approvals.receive({
    ...req,
    params: { ...req.params, additionalPermissions: { network: { enabled: true } } },
  });
  const token = (store.db.prepare('SELECT token FROM approvals').get() as any).token;
  assert.throws(() => approvals.resolve(token, 'D1', 'root', 'accept'));
  approvals.resolve(token, 'D1', 'root', 'decline');
  store.close();
});

test('secret input fields are never persisted or forwarded to Slack', () => {
  const { store, approvals } = fixture();
  approvals.receive({
    id: 14,
    method: 'item/tool/requestUserInput',
    params: {
      threadId: 'session',
      questions: [{ id: 'password', question: 'private question content', isSecret: true }],
    },
  });
  assert.equal((store.db.prepare('SELECT count(*) AS n FROM approvals').get() as any).n, 0);
  assert.ok(!JSON.stringify(store.outgoing()).includes('private question content'));
  store.close();
});
test('a command that would be truncated cannot be approved by forging its button action', () => {
  const { store, approvals } = fixture();
  approvals.receive({ ...req, params: { ...req.params, reason: 'x'.repeat(3000) } });
  const token = (store.db.prepare('SELECT token FROM approvals').get() as any).token;
  assert.throws(() => approvals.resolve(token, 'D1', 'root', 'accept'));
  store.close();
});

test('remote controls offer only decisions present in the original request', () => {
  const { store, approvals, sent } = fixture();
  try {
    approvals.receive({ ...req, params: { ...req.params, availableDecisions: ['accept'] } });
    const out = store.outgoing()[0],
      buttons = JSON.parse(out.blocks)[1].elements;
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].action_id, 'approval_accept');
    assert.throws(() => approvals.resolve(buttons[0].value, 'D1', 'root', 'decline'));
    assert.equal(sent.length, 0);
  } finally {
    store.close();
  }
});

test('nonblocking questions stay local rather than being closed from a terminal turn snapshot', () => {
  const { store, approvals } = fixture();
  try {
    approvals.receive({
      id: 87,
      method: 'item/tool/requestUserInput',
      params: {
        threadId: 'session',
        turnId: 'turn',
        itemId: 'item',
        isBlocking: false,
        questions: [{ id: 'q', header: 'Choice', question: 'Which?', isOther: true }],
      },
    });
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM approvals').get()?.n, 0);
  } finally {
    store.close();
  }
});
