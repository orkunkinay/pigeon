import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { WebClient } from '@slack/web-api';
import { Store } from '../src/store.js';
import { CodexAdapter } from '../src/runtimes/codex/adapter.js';
import { SessionRecovery } from '../src/core/recovery.js';
import { CodexRpc } from '../src/runtimes/codex/rpc.js';
import { discussionRestrictions } from '../src/core/discussions.js';
import { readSecret } from '../src/security/keychain.js';
import { readConfig, home } from '../src/config.js';
import { slackLogger } from '../src/log.js';
if (!process.argv.includes('--run'))
  throw Error(
    'Pass --run to create and terminate only a disposable test app-server, then prepare a private Slack recovery test.',
  );
const binary = join(homedir(), '.codex/packages/app-server-daemon/current/bin/codex');
const child = spawn(binary, ['app-server', '--listen', 'stdio://'], {
  stdio: ['pipe', 'pipe', 'pipe'],
});
child.stderr.resume();
let next = 0;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
const completed = new Map<string, any>();
let main: string | undefined;
let sleepStarted = false;
createInterface({ input: child.stdout }).on('line', (line) => {
  try {
    const m = JSON.parse(line);
    if (m.id !== undefined && pending.has(m.id)) {
      const p = pending.get(m.id)!;
      pending.delete(m.id);
      m.error ? p.reject(Error(m.error.message)) : p.resolve(m.result);
    }
    if (m.params?.threadId === main) {
      if (m.method === 'turn/completed') completed.set(m.params.turn.id, m.params.turn);
      if (
        m.method === 'item/started' &&
        m.params.item?.type === 'commandExecution' &&
        m.params.item.command?.includes('sleep')
      )
        sleepStarted = true;
    }
  } catch {}
});
const call = (method: string, params: any) =>
  new Promise<any>((resolve, reject) => {
    const id = ++next;
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    setTimeout(() => {
      if (pending.delete(id)) reject(Error('Disposable test RPC timed out'));
    }, 30000).unref();
  });
const wait = async (check: () => boolean) => {
  for (let n = 0; n < 240 && !check(); n++) await new Promise((r) => setTimeout(r, 250));
  assert.ok(check(), 'Expected disposable test runtime event');
};
const rpc = new CodexRpc();
const evidence: any = { date: new Date().toISOString(), privateRuntimeTerminated: false };
try {
  await call('initialize', {
    clientInfo: { name: 'pigeon_recovery_probe', version: '0.1.0' },
    capabilities: { experimentalApi: true, requiredHumanApproval: true },
  });
  child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
  await rpc.connect();
  evidence.runtimeVersion = rpc.version;
  const cwd = await mkdtemp(join(tmpdir(), 'pigeon-recovery-live-'));
  await writeFile(join(cwd, 'unfinished-result.txt'), 'PARTIAL-RECOVERY-7421\n');
  const config = discussionRestrictions(
    (await rpc.call('config/read', { includeLayers: false })).config,
  );
  config['features.shell_tool'] = true;
  const started = await call('thread/start', {
    cwd,
    sandbox: 'read-only',
    approvalPolicy: 'on-request',
    config,
    threadSource: 'pigeon-recovery-test',
  });
  main = started.thread.id;
  const seed = await call('turn/start', {
    threadId: main,
    input: [
      {
        type: 'text',
        text: 'Remember recovery marker RECOVERY-7421 for this disposable test. The task is an unfinished browser test investigation. No actual tests have run. A partial artifact unfinished-result.txt exists and must be preserved. Confirm the marker without tools.',
        text_elements: [],
      },
    ],
  });
  await wait(() => completed.has(seed.turn.id));
  try {
    await rpc.call('thread/resume', { threadId: main, excludeTurns: true });
    throw Error('Expected writer conflict');
  } catch (e: any) {
    assert.match(e.message, /active writer|already.*owned|ownership/i);
    evidence.existingWriterRejected = true;
  }
  if (process.argv.includes('--normal-exit')) {
    const exited = new Promise<void>((r) => child.once('exit', () => r()));
    child.stdin.end();
    await Promise.race([
      exited,
      new Promise((_, reject) =>
        setTimeout(() => reject(Error('Normal shutdown timed out')), 10000).unref(),
      ),
    ]);
    const saved = await rpc.call('thread/read', { threadId: main, includeTurns: false });
    assert.equal(saved.thread.status.type, 'notLoaded');
    const store = new Store(':memory:');
    const manager = new SessionRecovery(new CodexAdapter(rpc), () => false, store);
    let final: any;
    rpc.on('notification', (m) => {
      if (m.params?.threadId === main && m.method === 'turn/completed') {
        manager.operations.complete(main!, m.params.turn.id, m.params.turn.status);
        final = m.params.turn;
      }
    });
    const result = await manager.resume(
      {
        id: main!,
        project: 'recovery-test',
        cwd,
        name: 'normal-exit',
        status: 'saved',
        source: 'appServer',
        updatedAt: Date.now() / 1000,
      },
      'Continue the disposable test by recalling its original recovery marker. Do not run commands or change files.',
      'normal-exit',
    );
    await wait(() => !!final);
    assert.equal(final.status, 'completed');
    assert.equal(result.recoveryMode, 'resumed-original-thread');
    const evidence = {
      date: new Date().toISOString(),
      runtimeVersion: rpc.version,
      main,
      normalStdinEofExit: true,
      childExitCode: child.exitCode,
      savedBeforeRecovery: true,
      sameOriginalThread: true,
      recoveryMode: result.recoveryMode,
      turn: result.turn.id,
      state: manager.operations.get('normal-exit').state,
      limitation:
        'Orderly exit of a disposable official app-server; not a full interactive terminal shutdown test.',
    };
    assert.equal(evidence.state, 'COMPLETED');
    await writeFile(
      'docs/recovery-normal-exit-proof.json',
      JSON.stringify(evidence, null, 2) + '\n',
    );
    console.log(evidence);
    store.close();
  } else {
    const active = await call('turn/start', {
      threadId: main,
      input: [
        {
          type: 'text',
          text: 'For this harmless crash-recovery test, run exactly sleep 20 using the shell tool. Do not change files or run other commands. Wait for completion. Later continuation must inspect the partial artifact before doing anything consequential.',
          text_elements: [],
        },
      ],
    });
    await wait(() => sleepStarted);
    const exited = new Promise<void>((r) => child.once('exit', () => r()));
    child.kill('SIGKILL');
    await exited;
    evidence.privateRuntimeTerminated = true;
    evidence.terminationMode =
      'SIGKILL of the owned disposable app-server during harmless sleep 20';
    const read = await rpc.call('thread/read', { threadId: main, includeTurns: false });
    assert.equal(read.thread.id, main);
    assert.equal(read.thread.status.type, 'notLoaded');
    evidence.savedAfterCrash = true;
    const slack = new WebClient(await readSecret('bot'), {
      logger: slackLogger,
      timeout: 10000,
      retryConfig: { retries: 0 },
    });
    const channel = readConfig().dmChannel!;
    const post = await slack.chat.postMessage({
      channel,
      text: `Pigeon recovery test · ${cwd.split('/').at(-1)}\nThe disposable worker stopped during a harmless wait. In this thread ask what happened, then send “Continue my last Codex session.” The original marker is RECOVERY-7421; unfinished-result.txt must remain unchanged.`,
      unfurl_links: false,
      unfurl_media: false,
    });
    assert.ok(post.ts);
    const db = new DatabaseSync(join(home, 'pigeon.sqlite'));
    db.prepare('INSERT INTO bindings VALUES(?,?,?)').run(channel, post.ts, main);
    db.close();
    Object.assign(evidence, {
      main,
      cwd,
      channel,
      root: post.ts,
      interruptedTurn: active.turn.id,
      seedTurn: seed.turn.id,
    });
    await writeFile(
      '/tmp/pigeon-recovery-live-state.json',
      JSON.stringify(evidence, null, 2) + '\n',
    );
    console.log(JSON.stringify(evidence, null, 2));
  }
} finally {
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  await rpc.close();
}
