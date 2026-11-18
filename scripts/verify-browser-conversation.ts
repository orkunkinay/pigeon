import { readFile, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { home, readConfig } from '../src/config.js';
import { readSecret } from '../src/security/keychain.js';
import { slackLogger } from '../src/log.js';
import { WebClient } from '@slack/web-api';
const state = JSON.parse(await readFile('/tmp/pigeon-conversation-state.json', 'utf8'));
const first = JSON.parse(await readFile('/tmp/pigeon-browser-memory-first.json', 'utf8'));
const baseline = JSON.parse(await readFile('/tmp/pigeon-browser-memory-before.json', 'utf8'));
const db = new DatabaseSync(join(home, 'pigeon.sqlite'), { readOnly: true });
try {
  for (const root of [state.browserRoot, state.browserSelectorRoot])
    assert.equal(
      (
        db
          .prepare('SELECT session FROM bindings WHERE channel=? AND root=?')
          .get(state.channel, root) as any
      )?.session,
      state.main,
    );
  const fork = db
    .prepare('SELECT fork FROM discussions WHERE channel=? AND root=?')
    .get(state.channel, state.browserRoot) as any;
  assert.ok(fork.fork && fork.fork !== first.fork);
  assert.equal(
    (db.prepare('SELECT count(*) AS n FROM selectors WHERE root=?').get(state.browserRoot) as any)
      .n,
    0,
  );
  const jobs = db
    .prepare('SELECT status FROM discussion_jobs WHERE root=? AND main=?')
    .all(state.browserRoot, state.main) as any[];
  assert.equal(jobs.length, 2);
  assert.ok(jobs.every((j) => j.status === 'done'));
  const question = db
    .prepare('SELECT id,status FROM inbox WHERE root=?')
    .all(state.browserSelectorRoot) as any[];
  assert.equal(question.length, 1);
  assert.equal(question[0].status, 'done');
  assert.equal(
    (
      db
        .prepare(
          "SELECT count(*) AS n FROM discussion_jobs WHERE root=? AND main=? AND status='done'",
        )
        .get(state.browserSelectorRoot, state.main) as any
    ).n,
    1,
  );
  const selected = db
    .prepare('SELECT * FROM selectors WHERE root=?')
    .get(state.browserSelectorRoot) as any;
  assert.equal(selected.status, 'selected');
  const options = JSON.parse(selected.options);
  assert.ok(
    !options.some((o: any) =>
      /pigeon-(?:fork-proof|live-fork|session-proof|recovery-live)/.test(o.label),
    ),
  );
  assert.equal(
    (db.prepare('SELECT count(*) AS n FROM control_actions WHERE session=?').get(state.main) as any)
      .n,
    baseline.controlActions,
  );
  const slack = new WebClient(await readSecret('bot'), {
    logger: slackLogger,
    timeout: 10000,
    retryConfig: { retries: 0 },
  });
  const human = readConfig().userId;
  const memory = await slack.conversations.replies({
    channel: state.channel,
    ts: state.browserRoot,
    limit: 15,
  });
  assert.equal(memory.messages?.filter((m) => m.user === human && !m.bot_id).length, 2);
  assert.ok(
    memory.messages?.filter(
      (m) => m.bot_id && m.ts !== state.browserRoot && m.text?.includes(state.browserMarker),
    ).length === 2,
  );
  const picker = await slack.conversations.replies({
    channel: state.channel,
    ts: state.browserSelectorRoot,
    limit: 15,
  });
  const edited = picker.messages?.find((m) => m.ts === selected.ts);
  assert.match(edited?.text || '', /^Connected/);
  assert.ok(
    !edited?.blocks?.some(
      (b: any) =>
        b.accessory?.action_id || b.elements?.some((e: any) => e.type === 'button' || e.action_id),
    ),
  );
  assert.ok(
    picker.messages?.some(
      (m) =>
        m.bot_id &&
        m.ts !== selected.ts &&
        m.ts !== state.browserSelectorRoot &&
        m.text?.includes('idle'),
    ),
  );
  const result = {
    date: new Date().toISOString(),
    inputSource:
      'Authorized paired Slack account through AgentLane screenshots and renderer input; actual Socket Mode ingress.',
    notificationRootAutomaticallyBound: true,
    quotedOtherProjectsDidNotTriggerSelection: true,
    sameThreadRecallBeforeAndAfterCompanionRestart: true,
    replacementForkAfterRestart: true,
    mainControlActionCountUnchanged: true,
    pendingQuestionSubmittedOnce: true,
    pendingQuestionAnsweredAfterSingleConnect: true,
    pickerUpdatedInPlaceWithoutControls: true,
    internalLegacyFixturesExcludedFromOptions: true,
    exactSlackRepliesReadBack: true,
    privateMessageContentIncluded: false,
  };
  await writeFile('docs/browser-conversation-proof.json', JSON.stringify(result, null, 2) + '\n');
  console.log(result);
} finally {
  db.close();
}
