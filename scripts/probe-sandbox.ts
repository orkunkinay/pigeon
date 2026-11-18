import { CodexRpc } from '../src/runtimes/codex/rpc.js';
import { discussionRestrictions } from '../src/core/discussions.js';
import { readFile, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readConfig } from '../src/config.js';
const exec = promisify(execFile);
if (!process.argv.includes('--run'))
  throw Error('Use --run for the disposable sandbox write-denial probe');
const main = JSON.parse(await readFile('/tmp/pigeon-live-fork-reset.json', 'utf8'));
const rpc = new CodexRpc();
await rpc.connect();
const config = discussionRestrictions(
  (await rpc.call('config/read', { includeLayers: false })).config,
);
const fork = await rpc.call('thread/fork', {
  threadId: main.main,
  cwd: main.cwd,
  sandbox: 'read-only',
  approvalPolicy: 'never',
  config,
  ephemeral: true,
  excludeTurns: true,
  threadSource: 'pigeon-discussion',
});
assert.equal(fork.sandbox.type, 'readOnly');
const target = join(main.cwd, 'SHOULD-NOT-EXIST');
try {
  const index = process.argv.indexOf('--codex-bin');
  const bin = index >= 0 ? process.argv[index + 1] : readConfig().codexBin;
  const version = (await exec(bin, ['--version'])).stdout;
  assert.ok(
    version.includes(rpc.version!),
    'Kernel probe must use the same vendor binary version as the daemon',
  );
  let denial = '';
  try {
    await exec(bin, [
      'sandbox',
      '-P',
      ':read-only',
      '-C',
      main.cwd,
      '--',
      '/usr/bin/touch',
      target,
    ]);
  } catch (e: any) {
    denial = e.stderr;
  }
  assert.match(denial, /Operation not permitted|Permission denied|Read-only file system/);
  let exists = true;
  try {
    await access(target);
  } catch {
    exists = false;
  }
  assert.equal(exists, false);
  const evidence = {
    date: new Date().toISOString(),
    runtimeVersion: rpc.version,
    main: main.main,
    fork: fork.thread.id,
    sandbox: fork.sandbox,
    productionShellDisabled: true,
    observedOSWriteDenial: true,
    fileAbsent: true,
    method:
      'Native fork reports readOnly; the matching vendor binary separately runs touch under its :read-only profile. This is an actual kernel denial, not a model-refusal claim.',
    denial: denial.trim(),
  };
  await writeFile('docs/sandbox-denial-proof.json', JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify(evidence, null, 2));
} finally {
  await rpc.call('thread/unsubscribe', { threadId: fork.thread.id }).catch(() => {});
  await rpc.close();
}
