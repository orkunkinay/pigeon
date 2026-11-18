import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Approvals } from '../src/approvals.js';
const request = {
  id: 41,
  method: 'item/tool/requestUserInput',
  params: {
    threadId: 'main',
    turnId: 'turn',
    itemId: 'item',
    questions: [
      {
        id: 'q',
        header: 'Choice',
        question: 'Which?',
        isOther: false,
        options: [
          { label: 'Amber', description: 'A' },
          { label: 'Teal', description: 'B' },
        ],
      },
    ],
  },
};
function fixture() {
  const store = new Store(':memory:');
  store.bind('D', 'project', 'main');
  const sent: any[] = [];
  const rpc = {
    connected: true,
    respond(id: any, result: any) {
      sent.push({ id, result });
    },
    async call() {
      return { thread: { turns: [{ id: 'turn', status: 'completed' }] } };
    },
  };
  const approvals = new Approvals(store, rpc as any);
  approvals.receive(request);
  const token = (store.db.prepare('SELECT token FROM approvals').get() as any).token;
  approvals.posted(token, 'question');
  return { store, rpc, sent, approvals, token };
}
test('a malformed response does not claim or consume the native request', () => {
  const f = fixture();
  try {
    assert.throws(() => f.approvals.submit(f.token, 'D', 'question', {}));
    assert.throws(() =>
      f.approvals.submit(f.token, 'D', 'question', { answers: { wrong: { answers: ['Amber'] } } }),
    );
    assert.equal(f.approvals.status(f.token).status, 'pending');
    assert.equal(f.sent.length, 0);
    f.approvals.answer('D', 'question', 'Amber');
    assert.equal(f.sent.length, 1);
    assert.deepEqual(f.approvals.status(f.token), {
      status: 'submitted_unknown',
      authority: 'codex',
      accepted: null,
      winner: null,
    });
  } finally {
    f.store.close();
  }
});
test('local resolution and losing submissions never become confirmed acceptance', () => {
  const f = fixture();
  try {
    f.rpc.respond = () => {
      f.approvals.resolved(41, 'main');
    };
    f.approvals.answer('D', 'question', 'Amber');
    assert.equal(f.approvals.status(f.token).status, 'closed_unknown');
    assert.equal(f.approvals.status(f.token).accepted, null);
    assert.equal(f.approvals.answer('D', 'question', 'Run the tests'), true);
  } finally {
    f.store.close();
  }
});
test('native prompt edits remove controls, and stale edit completion cannot mask a newer state', () => {
  const f = fixture();
  try {
    f.approvals.answer('D', 'question', 'Amber');
    const edit = f.approvals.edits()[0];
    f.approvals.resolved(41, 'main');
    f.approvals.edited(edit.token, edit.desired);
    assert.ok(f.approvals.edits().length);
    assert.match(f.approvals.edits()[0].text, /does not report which answer won/);
  } finally {
    f.store.close();
  }
});
test('request-specific tombstones prevent late instructions after sensitive payload pruning', () => {
  const f = fixture();
  try {
    f.approvals.resolved(41, 'main');
    f.store.db.prepare('DELETE FROM approvals').run();
    assert.equal(f.approvals.answer('D', 'question', 'Resume the goal'), true);
    assert.equal(f.store.targets('main').length, 1);
    assert.equal(f.store.targets('main')[0].root, 'project');
    assert.equal(f.approvals.answer('D', 'project', 'Run the tests'), false);
  } finally {
    f.store.close();
  }
});
test('restart keeps acceptance unknown, rejects old tokens, and only fresh native replay reopens controls', async () => {
  const f = fixture();
  try {
    f.approvals.answer('D', 'question', 'Amber');
    const restarted = new Approvals(f.store, f.rpc as any);
    assert.equal(restarted.status(f.token).status, 'uncertain');
    assert.throws(() =>
      restarted.submit(f.token, 'D', 'question', { answers: { q: { answers: ['Teal'] } } }),
    );
    await restarted.reconcile();
    assert.equal(restarted.status(f.token).status, 'closed_unknown');
    restarted.receive(request);
    const row = f.store.db
      .prepare("SELECT token FROM approvals WHERE status='pending'")
      .get() as any;
    assert.notEqual(row.token, f.token);
    assert.equal(f.sent.length, 1);
  } finally {
    f.store.close();
  }
});

test('uncertain prompt creation is not replayable authority', () => {
  const f = fixture();
  try {
    f.approvals.postFailed(f.token);
    assert.equal(f.approvals.status(f.token).status, 'uncertain');
    assert.throws(() =>
      f.approvals.submit(f.token, 'D', 'question', { answers: { q: { answers: ['Amber'] } } }),
    );
    assert.equal(f.sent.length, 0);
  } finally {
    f.store.close();
  }
});
