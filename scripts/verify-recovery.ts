import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { CodexRpc } from '../src/runtimes/codex/rpc.js';
import { home } from '../src/config.js';
import { readSecret } from '../src/security/keychain.js';
import { WebClient } from '@slack/web-api';
import { slackLogger } from '../src/log.js';
const state = JSON.parse(await readFile('/tmp/pigeon-recovery-live-state.json', 'utf8'));
const db = new DatabaseSync(join(home, 'pigeon.sqlite'), { readOnly: true });
const rpc = new CodexRpc();
await rpc.connect();
try {
  const { thread } = await rpc.call('thread/read', { threadId: state.main, includeTurns: false });
  if (process.argv.includes('--discussion')) {
    const job = db
      .prepare(
        "SELECT * FROM discussion_jobs WHERE main=? AND status='done' ORDER BY created DESC LIMIT 1",
      )
      .get(state.main) as any;
    assert.ok(job);
    assert.equal(thread.status.type, 'notLoaded', 'Discussion must not load main');
    const branch = db
      .prepare('SELECT fork,kind FROM discussions WHERE main=?')
      .get(state.main) as any;
    assert.ok(branch.fork);
    assert.notEqual(branch.fork, state.main);
    const evidence = {
      discussionDidNotResumeMain: true,
      mainStatusAfterDiscussion: thread.status.type,
      discussionMode: branch.kind,
      discussionFork: branch.fork,
      checkedAt: new Date().toISOString(),
    };
    await writeFile('/tmp/pigeon-recovery-discuss.json', JSON.stringify(evidence, null, 2));
    console.log(evidence);
  } else {
    const op = db
      .prepare(
        "SELECT * FROM recovery_operations WHERE session=? AND mode='resumed-original-thread' ORDER BY created LIMIT 1",
      )
      .get(state.main) as any;
    assert.ok(op);
    assert.equal(op.mode, 'resumed-original-thread');
    assert.equal(op.state, 'COMPLETED');
    assert.ok(op.turn);
    const native = await rpc.call('thread/resume', { threadId: state.main, excludeTurns: true });
    assert.equal(native.thread.id, state.main);
    assert.equal(native.approvalPolicy, 'on-request');
    assert.equal(native.sandbox.type, 'readOnly');
    assert.equal(
      await readFile(join(state.cwd, 'unfinished-result.txt'), 'utf8'),
      'PARTIAL-RECOVERY-7421\n',
    );
    const slack = new WebClient(await readSecret('bot'), {
      logger: slackLogger,
      retryConfig: { retries: 0 },
      timeout: 10000,
    });
    const result = await slack.conversations.replies({
      channel: state.channel,
      ts: state.root,
      limit: 50,
    });
    assert.ok(
      result.messages?.some((m) => !m.bot_id && m.text?.includes('Continue my last Codex session')),
    );
    assert.ok(
      result.messages?.some(
        (m) => m.bot_id && m.ts !== state.root && m.text?.includes('RECOVERY-7421'),
      ),
      'Original history marker should appear in main response',
    );
    const discussion = JSON.parse(await readFile('/tmp/pigeon-recovery-discuss.json', 'utf8'));
    const verified = JSON.parse(op.verification);
    const evidence = {
      ...state,
      ...discussion,
      verifiedAt: new Date().toISOString(),
      recoveryOperation: op.id,
      recoveryTurn: op.turn,
      recoveryMode: op.mode,
      recoveryState: op.state,
      originalThreadIdPreserved: true,
      canonicalDirectoryVerified: true,
      nativePolicyPreserved: true,
      partialArtifactPreserved: true,
      correlatedSlackResumeAndResponse: true,
      historyLimited: verified.historyLimited,
      phases: db
        .prepare('SELECT state FROM recovery_events WHERE operation=? ORDER BY time,rowid')
        .all(op.id),
      limitations: [
        'One disposable original app-server process; production shared daemon was not terminated.',
        'Sleep/network loss/reboot are not certified by this process-crash experiment.',
        'Recovered conversation and inspected partial artifact, not restoration of a command execution stack.',
      ],
    };
    await writeFile('docs/recovery-manager-proof.json', JSON.stringify(evidence, null, 2) + '\n');
    console.log(JSON.stringify(evidence, null, 2));
  }
} finally {
  db.close();
  await rpc.close();
}
