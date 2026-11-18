import { CodexRpc } from '../src/runtimes/codex/rpc.js';
import { discussionRestrictions } from '../src/core/discussions.js';
import { companionCall } from '../src/agent/ipc.js';
import { home, readConfig } from '../src/config.js';
import { readSecret } from '../src/security/keychain.js';
import { slackLogger } from '../src/log.js';
import { WebClient } from '@slack/web-api';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
if (!process.argv.includes('--run'))
  throw Error(
    'Pass --run for disposable read-only native sessions and private Slack conversation tests.',
  );
const rpc = new CodexRpc();
await rpc.connect();
const turns = new Map<string, any>();
rpc.on('notification', (m) => {
  if (m.method === 'turn/completed') turns.set(m.params.turn.id, m.params.turn);
});
try {
  const config = discussionRestrictions(
    (await rpc.call('config/read', { includeLayers: false })).config,
  );
  const cwd = await mkdtemp(join(tmpdir(), 'pigeon-conversation-user-'));
  const main = await rpc.call('thread/start', {
    cwd,
    sandbox: 'read-only',
    approvalPolicy: 'never',
    config,
    threadSource: 'pigeon-conversation-proof',
  });
  const seed = await rpc.call('turn/start', {
    threadId: main.thread.id,
    input: [
      {
        type: 'text',
        text: 'This disposable session verifies communication continuity. No actual development task is authorized. Confirm briefly without tools.',
        text_elements: [],
      },
    ],
  });
  for (let n = 0; n < 120 && !turns.has(seed.turn.id); n++)
    await new Promise((r) => setTimeout(r, 250));
  assert.ok(turns.has(seed.turn.id));
  const other = await rpc.call('thread/start', {
    cwd: await mkdtemp(join(tmpdir(), 'pigeon-other-user-')),
    sandbox: 'read-only',
    approvalPolicy: 'never',
    config,
    threadSource: 'pigeon-conversation-proof',
  });
  const marker = `MEMORY-${Date.now()}`;
  const sent = await companionCall(
    {
      name: 'pigeon_notify_human',
      session: main.thread.id,
      callKey: `memory:${marker}`,
      arguments: {
        message: `Conversation memory check ${marker}. The next check is database listener exposure. This is an observed communication test update; no validation has actually run.`,
      },
    },
    new AbortController().signal,
  );
  assert.equal(sent.status, 'delivered');
  const db = new DatabaseSync(join(home, 'pigeon.sqlite'), { readOnly: true });
  const root = db
    .prepare('SELECT channel,root FROM human_requests WHERE id=?')
    .get(sent.request_id) as any;
  assert.equal(
    (
      db
        .prepare('SELECT session FROM bindings WHERE channel=? AND root=?')
        .get(root.channel, root.root) as any
    ).session,
    main.thread.id,
  );
  db.close();
  const slack = new WebClient(await readSecret('bot'), {
    logger: slackLogger,
    retryConfig: { retries: 0 },
    timeout: 10000,
  });
  const selector = await slack.chat.postMessage({
    channel: readConfig().dmChannel!,
    text: `Pigeon selector check. Ask a read-only question here, then connect to ${cwd.split('/').at(-1)}. The selector should be replaced and your question should continue automatically.`,
    unfurl_links: false,
    unfurl_media: false,
  });
  const state = {
    date: new Date().toISOString(),
    runtime: rpc.version,
    main: main.thread.id,
    other: other.thread.id,
    cwd,
    seedTurn: seed.turn.id,
    marker,
    ...root,
    selectorRoot: selector.ts,
  };
  await writeFile('/tmp/pigeon-conversation-state.json', JSON.stringify(state, null, 2));
  console.log(JSON.stringify(state, null, 2));
} finally {
  await rpc.close();
}
