import { CodexRpc } from '../src/runtimes/codex/rpc.js';
import { discussionRestrictions } from '../src/core/discussions.js';
import { readConfig, home } from '../src/config.js';
import { readSecret } from '../src/security/keychain.js';
import { slackLogger } from '../src/log.js';
import { WebClient } from '@slack/web-api';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
if (!process.argv.includes('--run'))
  throw Error('Use --run to start a harmless disposable Slack/runtime integration test');
const rpc = new CodexRpc();
await rpc.connect();
const cwd = await mkdtemp(join(tmpdir(), 'pigeon-live-fork-'));
const evidence: any = {
  date: new Date().toISOString(),
  runtimeVersion: rpc.version,
  cwd,
  events: [],
};
const state = '/tmp/pigeon-live-fork-state.json';
const completed = new Map<string, any>();
const save = () => writeFile(state, JSON.stringify(evidence, null, 2) + '\n');
rpc.on('notification', (m) => {
  const p = m.params;
  if (p?.threadId !== evidence.main) return;
  if (m.method === 'turn/completed') {
    completed.set(p.turn.id, p.turn);
    evidence.lastCompleted = { turn: p.turn.id, status: p.turn.status };
  }
  if (['turn/started', 'turn/completed', 'item/started', 'item/completed'].includes(m.method!)) {
    evidence.events.push({
      method: m.method,
      turn: p.turnId || p.turn?.id,
      itemType: p.item?.type,
      text: p.item?.text?.slice(0, 2500),
      status: p.turn?.status,
    });
    void save();
  }
});
const config = discussionRestrictions(
  (await rpc.call('config/read', { includeLayers: false })).config,
);
config['features.shell_tool'] = true;
const parent = await rpc.call('thread/start', {
  cwd,
  sandbox: 'read-only',
  approvalPolicy: 'on-request',
  config,
  threadSource: 'pigeon-integration-main',
});
evidence.main = parent.thread.id;
const slack = new WebClient(await readSecret('bot'), {
  logger: slackLogger,
  timeout: 10000,
  retryConfig: { retries: 0 },
});
const channel = readConfig().dmChannel!;
const root = await slack.chat.postMessage({
  channel,
  text: `Pigeon routing test · ${cwd.split('/').at(-1)}\nThis disposable worker compares Playwright and CDP. Ask discussion questions here; explicit instructions will reach only this test worker.`,
  unfurl_links: false,
  unfurl_media: false,
});
assert.ok(root.ts);
evidence.root = root.ts;
evidence.channel = channel;
// Test fixture binds only the new private test root, without opening Store's crash-recovery path.
const db = new DatabaseSync(join(home, 'pigeon.sqlite'));
db.prepare('INSERT INTO bindings VALUES(?,?,?)').run(channel, root.ts, parent.thread.id);
db.close();
await save();
await new Promise((r) => setTimeout(r, 2200));
const seed = await rpc.call('turn/start', {
  threadId: parent.thread.id,
  input: [
    {
      type: 'text',
      text: 'For this disposable benchmark test, remember marker PIGEON-LIVE-6814. We are comparing Playwright and direct CDP. Confirm the marker without using tools or modifying files.',
      text_elements: [],
    },
  ],
});
for (let n = 0; n < 180 && !completed.has(seed.turn.id); n++)
  await new Promise((r) => setTimeout(r, 500));
assert.ok(completed.has(seed.turn.id));
evidence.seedTurn = seed.turn.id;
const active = await rpc.call('turn/start', {
  threadId: parent.thread.id,
  input: [
    {
      type: 'text',
      text: 'This is a harmless long-running runtime integration test. Use the command tool to run sleep 240, and keep waiting for it to finish. Do not modify files or run other project operations. You may receive explicit steering or interruption during the wait. When later asked about the marker, recall PIGEON-LIVE-6814.',
      text_elements: [],
    },
  ],
});
evidence.activeTurn = active.turn.id;
await save();
console.log(
  JSON.stringify(
    { main: evidence.main, root: evidence.root, activeTurn: evidence.activeTurn, cwd },
    null,
    2,
  ),
);
// Keep the original test client connected for independent non-interference observations.
const timer = setInterval(() => void save(), 2000);
process.on('SIGTERM', async () => {
  clearInterval(timer);
  await save();
  await rpc.close();
  process.exit(0);
});
