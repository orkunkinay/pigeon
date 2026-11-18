/** Read only the disposable UI fixture's own Slack roots and native history. */
import { readFile, writeFile, realpath } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { WebClient } from '@slack/web-api';
import { CodexRpc } from '../src/runtimes/codex/rpc.js';
import { home, readConfig } from '../src/config.js';
import { homedir } from 'node:os';
import { readSecret } from '../src/security/keychain.js';
import { slackLogger } from '../src/log.js';
import assert from 'node:assert/strict';
if (process.argv[2] !== '--run' || !process.argv[3])
  throw Error('Use --run FIXTURE_STATE_JSON [FIXTURE_EVENTS_JSON].');
const state = JSON.parse(await readFile(process.argv[3], 'utf8'));
assert.ok(state.cwd.includes('/pigeon-arbitration-ui-'));
assert.equal(state.channel, readConfig().dmChannel);
const rpc = new CodexRpc();
await rpc.connect();
try {
  const { thread } = await rpc.call('thread/read', { threadId: state.id, includeTurns: true });
  assert.equal(thread.id, state.id);
  assert.equal(await realpath(thread.cwd), await realpath(state.cwd));
  assert.equal(thread.threadSource, 'pigeon-integration-main');
  assert.ok(thread.cwd.includes('/pigeon-arbitration-ui-'));
  const db = new DatabaseSync(join(home, 'pigeon.sqlite'), { readOnly: true });
  const rows = db
    .prepare(
      'SELECT a.rpc_id,a.root,a.status,n.ts,n.desired,n.edited,n.turn_id FROM approvals a JOIN native_messages n USING(token) WHERE a.session=? ORDER BY a.rowid',
    )
    .all(state.id) as any[];
  const mainActions = (
    db.prepare('SELECT count(*) AS n FROM control_actions WHERE session=?').get(state.id) as any
  ).n;
  const discussions = (
    db.prepare('SELECT count(*) AS n FROM discussion_jobs WHERE main=?').get(state.id) as any
  ).n;
  db.close();
  const slack = new WebClient(await readSecret('bot'), {
    logger: slackLogger,
    timeout: 10000,
    retryConfig: { retries: 0 },
  });
  const prompts = [];
  for (const row of rows) {
    if (!row.ts) continue;
    const response = await slack.conversations.replies({
      channel: state.channel,
      ts: row.ts,
      limit: 100,
    });
    assert.ok(!response.response_metadata?.next_cursor, 'Incomplete fixture evidence');
    const messages = response.messages || [];
    const actions = messages[0]?.blocks?.filter((b: any) => b.type === 'actions').length || 0;
    if (row.status !== 'pending') assert.equal(actions, 0, 'Closed native controls must disappear');
    assert.ok(!['responded', 'accepted'].includes(row.status));
    prompts.push({
      requestId: row.rpc_id,
      turnId: row.turn_id,
      status: row.status,
      controlsRemoved: actions === 0,
      editConverged: row.desired === row.edited,
      messages: messages.map((m) => ({ bot: !!m.bot_id, text: m.text })),
    });
  }
  assert.equal(mainActions, 0, 'Late request answers cannot become main instructions');
  assert.equal(discussions, 0, 'Late request answers cannot fall through to discussion');
  let labels: any[] = [];
  if (process.argv[4])
    labels = JSON.parse(await readFile(process.argv[4], 'utf8')).filter(
      (e: any) => e.event === 'case',
    );
  let observedCompanionBuild: string | null = null;
  try {
    observedCompanionBuild =
      (
        await readFile(join(homedir(), 'Library/LaunchAgents/dev.pigeon.companion.plist'), 'utf8')
      ).match(/runtimes\/([^/]+)\/dist\/cli\.js/)?.[1] || null;
  } catch {}
  const proof = {
    observedCompanionBuild,
    date: new Date().toISOString(),
    runtimeVersion: rpc.version,
    originalThreadPreserved: true,
    winnerIdentified: false,
    fullWinnerGuarantee: false,
    mainActions,
    discussionJobs: discussions,
    prompts,
    cases: thread.turns.map((t: any) => ({
      turnId: t.id,
      labels: labels.filter((l) => l.turnId === t.id).map((l) => l.label),
      status: t.status,
      outputs: t.items
        .filter((i: any) => i.type === 'agentMessage' || i.type === 'commandExecution')
        .map((i: any) => ({ type: i.type, text: i.text, output: i.aggregatedOutput })),
    })),
  };
  const path = 'docs/arbitration-slack-proof.json';
  let previous: any = { fixtures: [] };
  try {
    previous = JSON.parse(await readFile(path, 'utf8'));
  } catch {}
  previous.fixtures = [
    ...(previous.fixtures || []).filter((f: any) => f.fixture !== state.id),
    { fixture: state.id, ...proof },
  ];
  await writeFile(path, JSON.stringify(previous, null, 2) + '\n');
  console.log({
    nativePrompts: prompts.length,
    controlsRemoved: prompts.every((p) => p.controlsRemoved),
    mainActions,
    winnerIdentified: false,
  });
} finally {
  await rpc.close();
}
