import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebClient } from '@slack/web-api';
import assert from 'node:assert/strict';
import { home } from '../src/config.js';
import { readSecret } from '../src/security/keychain.js';
import { slackLogger } from '../src/log.js';
import { CodexRpc } from '../src/runtimes/codex/rpc.js';
const state = JSON.parse(await readFile('/tmp/pigeon-live-fork-reset.json', 'utf8'));
const control = JSON.parse(await readFile('/tmp/pigeon-live-control-turn.json', 'utf8'));
const evidence = JSON.parse(await readFile('docs/live-fork-proof.json', 'utf8'));
assert.equal(state.main, evidence.main);
assert.equal(state.main, control.main);
const db = new DatabaseSync(join(home, 'pigeon.sqlite'), { readOnly: true });
const actions = db
  .prepare(
    'SELECT id,session,turn,kind,state FROM control_actions WHERE session=? ORDER BY updated',
  )
  .all(state.main) as any[];
const steer = actions.find((a) => a.kind === 'instruction' && a.turn === control.turn);
assert.equal(steer?.state, 'interrupted');
assert.ok(
  actions.some((a) => a.kind === 'interrupt' && ['accepted', 'interrupted'].includes(a.state)),
);
const resume = actions.find((a) => a.kind === 'resume' && a.state === 'completed');
assert.ok(resume?.turn);
const saved = JSON.parse(await readFile('/tmp/pigeon-saved-recovery-state.json', 'utf8'));
assert.equal(saved.unloadedBeforeResume, true);
const channel = (
  db
    .prepare('SELECT channel FROM bindings WHERE root=? AND session=?')
    .get(state.root, state.main) as any
).channel;
db.close();
const slack = new WebClient(await readSecret('bot'), {
  logger: slackLogger,
  timeout: 10000,
  retryConfig: { retries: 0 },
});
const messages = await slack.conversations.replies({ channel, ts: state.root, limit: 100 });
assert.ok(
  messages.messages?.some(
    (m) =>
      m.bot_id &&
      /Original marker: PIGEON-LIVE-6814/.test(m.text || '') &&
      /Steering marker: STEER-6814/.test(m.text || ''),
  ),
);
const rpc = new CodexRpc();
await rpc.connect();
const loaded = await rpc.call('thread/loaded/list', { limit: 100 });
assert.ok(loaded.data.includes(state.main));
const { thread } = await rpc.call('thread/read', { threadId: state.main, includeTurns: false });
assert.equal(thread.id, state.main);
const settings = await rpc.call('thread/resume', { threadId: state.main, excludeTurns: true });
assert.equal(settings.sandbox.type, 'readOnly');
assert.equal(settings.approvalPolicy, 'on-request');
await rpc.close();
Object.assign(evidence, {
  verifiedAt: new Date().toISOString(),
  runtimeVersion: '0.170.0',
  instructionReachedOriginalMain: true,
  activeSteerTurn: control.turn,
  activeSteerPreservedTurn: true,
  exactMainInterrupted: true,
  savedConversationUnloadedBeforeExplicitResume: true,
  recoveryTurn: resume.turn,
  recoveredSameThread: true,
  recoveredSteeringMarker: true,
  recoveredSandbox: settings.sandbox,
  recoveredApprovalPolicy: settings.approvalPolicy,
  independentCodingWorkerCreated: false,
  limitations: [
    'One disposable main; no statistical latency baseline.',
    'Saved conversation recovery, not restoration of a killed command.',
    'A configuration incompatibility and canonical-path check initially failed closed before fixes.',
  ],
});
await writeFile('docs/live-fork-proof.json', JSON.stringify(evidence, null, 2) + '\n');
console.log(JSON.stringify(evidence, null, 2));
