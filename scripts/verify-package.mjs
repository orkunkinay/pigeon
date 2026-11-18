import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
const exec = promisify(execFile);
const tar = resolve(process.argv[2] || '/tmp/pigeon-release/pigeon-dev-cli-0.1.0.tgz');
const dir = await mkdtemp(join(tmpdir(), 'pigeon-install-'));
const installed = join(dir, 'install'),
  state = join(dir, 'state');
const started = performance.now();
try {
  await exec(
    'npm',
    [
      'install',
      '--prefix',
      installed,
      '--ignore-scripts',
      '--omit=dev',
      '--no-audit',
      '--no-fund',
      tar,
    ],
    { timeout: 120000 },
  );
  const cli = join(installed, 'node_modules/@pigeon-dev/cli/dist/cli.js');
  const help = await exec(process.execPath, [cli, 'help']);
  assert.match(help.stdout, /Pigeon/);
  const source = join(installed, 'node_modules/@pigeon-dev/cli/dist/daemon/runtime.js');
  const stage = await exec(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const {stageRuntime}=await import(${JSON.stringify(source)});console.log(await stageRuntime(${JSON.stringify(cli)}));`,
    ],
    { env: { ...process.env, PIGEON_HOME: state }, timeout: 120000 },
  );
  const stableCli = stage.stdout.trim().split('\n').at(-1);
  assert.ok(stableCli.startsWith(state));
  await rm(installed, { recursive: true, force: true });
  const survives = await exec(process.execPath, [stableCli, 'help'], {
    env: { ...process.env, PIGEON_HOME: state },
  });
  assert.match(survives.stdout, /Pigeon/);
  const stagedDist = resolve(stableCli, '..');
  await exec(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import assert from 'node:assert/strict';
    const {Store}=await import(${JSON.stringify(join(stagedDist, 'store.js'))});
    const {Approvals}=await import(${JSON.stringify(join(stagedDist, 'approvals.js'))});
    const {SessionRecovery}=await import(${JSON.stringify(join(stagedDist, 'core/recovery.js'))});
    let calls=0;const store=new Store(${JSON.stringify(join(state, 'recovery-check.sqlite'))});
    const manager=new SessionRecovery({rpc:{call(){calls++;throw Error('No automatic execution allowed');}}},()=>false,store);
    assert.ok(store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='recovery_operations'").get());
    assert.equal(manager.operations.diagnostics().length,0);assert.equal(calls,0);
    store.bind('D','root','main');store.conversations.record({id:'root-event',channel:'D',root:'root',session:'main',source:'main',text:'PACKAGED-MEMORY-37',ts:'root',state:'delivered'});
    assert.match(store.conversations.context('D','root','main','Remember the update'),/PACKAGED-MEMORY-37/);
    assert.ok(store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='internal_sessions'").get());
    store.db.prepare('INSERT INTO approvals VALUES(?,?,?,?,?,?,?,?,?,?)').run('old','generation','1','main','D','legacy','item/tool/requestUserInput','{}','responded',Date.now()+10000);
    const requests=new Approvals(store,{connected:false,respond(){throw Error('Must not send during migration');}});
    assert.equal(requests.status('old').status,'uncertain');assert.equal(requests.status('old').accepted,null);
    assert.equal(requests.answer('D','legacy','Run tests'),true);
    assert.ok(store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='native_roots'").get());store.close();
  `,
    ],
    { env: { ...process.env, PIGEON_HOME: state } },
  );
  const recoverySkill = await readFile(
    join(stagedDist, 'agent/skill/references/recovery.md'),
    'utf8',
  );
  assert.match(recoverySkill, /uncertain|Unconfirmed/);
  const result = {
    date: new Date().toISOString(),
    node: process.version,
    cleanPrefixInstall: true,
    cliHelp: true,
    immutableRuntimeSurvivedSourceDeletion: true,
    recoverySchemaInitialized: true,
    noExecutionOnInitialization: true,
    recoverySkillPackaged: true,
    conversationJournalVerified: true,
    nativeArbitrationMigrationVerified: true,
    unknownAcceptancePreserved: true,
    totalInstallAndStageMs: Math.round(performance.now() - started),
    tarballBytes: (await stat(tar)).size,
  };
  await writeFile('docs/package-proof.json', JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
} finally {
  await rm(dir, { recursive: true, force: true });
}
