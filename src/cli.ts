#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, rm, rmdir, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { WebClient } from '@slack/web-api';
import { slackLogger } from './log.js';
import { Voice, personality, changePersonality } from './conversation/voice.js';
import { home, readConfig, saveConfig } from './config.js';
import { readSecret, deleteSecrets } from './security/keychain.js';
import { CodexRpc } from './runtimes/codex/rpc.js';
import { DatabaseSync } from 'node:sqlite';
import { SessionRecovery } from './core/recovery.js';
import { CodexAdapter } from './runtimes/codex/adapter.js';
import { Store } from './store.js';
import { SlackBridge } from './transports/slack/bridge.js';
import { setup } from './setup.js';
import { installService, removeService } from './daemon/service.js';
import { installAgentIntegration, removeAgentIntegration, registration } from './agent/install.js';
import { stageRuntime } from './daemon/runtime.js';
import { runMcp } from './agent/mcp.js';
import { verifyAgentIntegration } from './agent/verify.js';
const exec = promisify(execFile);
const command = process.argv[2] || 'help';
async function agentSetup(codex: string, cli: string) {
  await installAgentIntegration(codex, cli);
  console.log(await verifyAgentIntegration(cli));
}
async function sessionList() {
  const rpc = new CodexRpc();
  try {
    await rpc.connect();
    const hidden = new Set<string>();
    try {
      const db = new DatabaseSync(join(home, 'pigeon.sqlite'), { readOnly: true });
      try {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='internal_sessions'").get())
          for (const row of db.prepare('SELECT id FROM internal_sessions').all() as any[])
            hidden.add(row.id);
      } finally {
        db.close();
      }
    } catch {}
    const recovery = new SessionRecovery(new CodexAdapter(rpc), (id) => hidden.has(id));
    try {
      return await recovery.sessions();
    } finally {
      recovery.store.close();
    }
  } finally {
    await rpc.close();
  }
}
async function run() {
  if (command === 'mcp') {
    await runMcp();
    return;
  }
  if (command === 'install-agent') {
    const config = readConfig();
    await agentSetup(config.codexBin, await stageRuntime(fileURLToPath(import.meta.url)));
    return;
  }
  if (command === 'voice') {
    const config = readConfig();
    if (process.argv[3] === 'reset') {
      config.personality = personality();
      saveConfig(config);
    } else if (process.argv[3] === 'set') {
      const key = process.argv[4],
        value = process.argv.slice(5).join(' ');
      if (!key || !value) throw Error('Usage: pigeon voice set OPTION VALUE');
      config.personality = changePersonality(config.personality, key, value);
      saveConfig(config);
    } else if (process.argv[3])
      throw Error('Use pigeon voice, pigeon voice set OPTION VALUE, or pigeon voice reset.');
    console.log(JSON.stringify(personality(config.personality), null, 2));
    if (process.argv[3])
      console.log('Saved. The running service picks this up within five seconds.');
    return;
  }

  if (command === 'sessions') {
    console.log(JSON.stringify(await sessionList(), null, 2));
    return;
  }
  if (command === 'setup') {
    const { stdout } = await exec('/usr/bin/which', ['codex']);
    let configured = false;
    try {
      readConfig();
      configured = true;
    } catch {}
    if (configured && readConfig().userId && !process.argv.includes('--reconnect')) {
      const config = readConfig();
      const auth = await new WebClient(await readSecret('bot'), {
        logger: slackLogger,
        timeout: 10000,
        retryConfig: { retries: 0 },
      }).auth.test();
      if (auth.team_id !== config.teamId) throw Error('Slack workspace mismatch');
      const cli = await installService(fileURLToPath(import.meta.url));
      await agentSetup(config.codexBin, cli);
      console.log(
        'Pigeon updated. Skill and MCP registered; fresh sessions load global awareness.',
      );
      return;
    }
    if (configured) await removeService();
    try {
      await setup(stdout.trim());
      console.log('Credentials saved. Completing installation.');
      await daemon(true);
    } catch (e) {
      if (configured) await installService(fileURLToPath(import.meta.url));
      throw e;
    }
    return;
  }
  if (command === 'install-service') {
    const config = readConfig();
    const cli = await installService(fileURLToPath(import.meta.url));
    await agentSetup(config.codexBin, cli);
    console.log('Pigeon LaunchAgent installed.');
    return;
  }
  if (command === 'pair') {
    await daemon(true);
    return;
  }
  if (command === 'daemon') {
    await daemon(false);
    return;
  }
  if (command === 'status' || command === 'doctor') {
    let config;
    try {
      config = readConfig();
      console.log(
        `Slack: configured for ${config.teamId}; ${config.userId ? 'paired' : 'not paired — run pigeon pair'}`,
      );
    } catch {
      console.log('Slack: not configured — run pigeon setup');
    }
    try {
      const db = new DatabaseSync(join(home, 'pigeon.sqlite'), { readOnly: true });
      try {
        if (
          db
            .prepare(
              "SELECT 1 FROM sqlite_master WHERE type='table' AND name='recovery_operations'",
            )
            .get()
        ) {
          const last = db
            .prepare(
              'SELECT state,mode,error FROM recovery_operations ORDER BY updated DESC LIMIT 1',
            )
            .get() as any;
          console.log(
            last
              ? `Last recovery: ${last.state}; mode: ${last.mode || 'not connected'}; category: ${last.error || 'none'}`
              : 'Recovery: available; execution requires an explicit request',
          );
        }
      } finally {
        db.close();
      }
    } catch {}
    for (const k of ['bot', 'app'] as const)
      try {
        await readSecret(k);
        console.log(`Keychain ${k} credential: available`);
      } catch {
        console.log(`Keychain ${k} credential: unavailable`);
      }
    try {
      const health = JSON.parse(await readFile(join(home, 'health.json'), 'utf8'));
      try {
        process.kill(health.pid, 0);
      } catch {
        health.time = 0;
      }
      console.log(
        `Background service: ${Date.now() - health.time < 30000 ? 'running' : 'stale or stopped'}; Slack: ${health.slack ? 'connected' : 'disconnected'}; Codex: ${health.codex ? 'connected' : 'disconnected'}`,
      );
      console.log(
        `Discussion isolation: ${health.discussionProfileVerified ? 'verified profile enabled' : 'unavailable on this runtime; read-only status still works'}; runtime ${health.runtimeVersion || 'unknown'}`,
      );
    } catch {
      console.log('Background service: not running');
    }
    try {
      const s = await sessionList();
      console.log(`Codex shared runtime: connected; ${s.length} live/saved conversations`);
      console.log(
        'Live controls use this shared daemon. Saved conversation can resume explicitly when ownership permits. Embedded/private app servers are unsupported.',
      );
    } catch {
      console.log(
        'Codex control unavailable. Open Codex normally; check codex app-server daemon version. Pigeon never resumes history as a substitute.',
      );
    }
    if (command === 'doctor' && config) {
      console.log(
        `Pigeon MCP registration: ${(await registration(config.codexBin)) ? 'present' : 'missing — run pigeon install-agent'}`,
      );
      console.log(await verifyAgentIntegration(fileURLToPath(import.meta.url)));
      try {
        const auth = await new WebClient(await readSecret('bot'), {
          logger: slackLogger,
          timeout: 10000,
          retryConfig: { retries: 0 },
        }).auth.test();
        console.log(
          `Slack bot authorization: ${auth.team_id === config.teamId ? 'valid' : 'workspace mismatch — run setup again'}`,
        );
      } catch {
        console.log(
          'Slack bot authorization: revoked, expired, or unreachable — check network or run pigeon setup --reconnect',
        );
      }
      try {
        await new WebClient(await readSecret('app'), {
          logger: slackLogger,
          timeout: 10000,
          retryConfig: { retries: 0 },
        }).apiCall('apps.connections.open');
        console.log('Slack Socket Mode credential: valid');
      } catch {
        console.log('Slack Socket Mode credential: revoked, expired, or unreachable');
      }
      try {
        const r = await exec(config.codexBin, ['app-server', 'daemon', 'version']);
        console.log(r.stdout.trim());
      } catch {
        console.log('Codex executable unavailable. Run setup again.');
      }
    }
    return;
  }
  if (command === 'logs') {
    const p = spawn('/usr/bin/tail', ['-n', '80', '-f', join(home, 'pigeon.log')], {
      stdio: 'inherit',
    });
    await new Promise((r) => p.on('exit', r));
    return;
  }
  if (command === 'uninstall') {
    const preserved = await removeAgentIntegration(readConfig().codexBin);
    if (preserved.length)
      throw Error(
        `User-modified integration files preserved: ${preserved.join(', ')}. Service and credentials remain until these are reviewed.`,
      );
    await removeService();
    await deleteSecrets();
    for (const name of [
      'config.json',
      'health.json',
      'pigeon.sqlite',
      'pigeon.sqlite-wal',
      'pigeon.sqlite-shm',
      'pigeon.log',
      'daemon.lock',
      'runtimes',
      'discussions',
      'companion.sock',
    ])
      await rm(join(home, name), { recursive: true, force: true });
    await rmdir(home).catch(() => {});
    console.log(
      'Pigeon service, credentials and local state removed. Codex and the Slack application were left intact.',
    );
    return;
  }
  console.log(
    'Pigeon — your coding agent is one message away.\n\npigeon setup           Connect Slack, install skill and MCP\npigeon status          Check connection and service state\npigeon doctor          Diagnose runtime and credentials\npigeon sessions        List live shared-daemon sessions\npigeon voice           Show or customize the colleague voice\npigeon pair            Pair after a previously saved setup\npigeon install-service Install the macOS background service\npigeon install-agent   Install or repair agent awareness\npigeon logs            Follow redacted service logs\npigeon uninstall       Remove local Pigeon installation',
  );
}
async function daemon(pair: boolean) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  // Atomic directory claim with stale-owner detection prevents competing Socket Mode consumers.
  const lock = join(home, 'daemon.lock');
  try {
    await mkdir(lock);
  } catch {
    let pid = 0;
    try {
      pid = Number(await readFile(join(lock, 'pid'), 'utf8'));
      process.kill(pid, 0);
      throw Error('Pigeon is already running. Stop its service before pairing.');
    } catch (e: any) {
      if (e.code !== 'ESRCH' && e.code !== 'ENOENT') throw e;
    }
    const info = await stat(lock);
    if (!pid && Date.now() - info.mtimeMs < 30000)
      throw Error('Pigeon is starting in another process.');
    await rm(lock, { recursive: true, force: true });
    await mkdir(lock);
  }
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(lock, 'pid'), String(process.pid));
  const config = readConfig();
  // Start is idempotent: keep future normal CLI launches on the shared runtime. Never restart or upgrade Codex.
  const store = new Store(join(home, 'pigeon.sqlite'), () => new Voice(config.personality));
  let bridge: SlackBridge | undefined;
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    await bridge?.stop().catch(() => {});
    store.close();
    await rm(lock, { recursive: true, force: true });
  };
  try {
    const code = pair && !config.userId ? randomBytes(12).toString('hex') : undefined;
    if (!config.userId && !code) throw Error('Slack user not paired. Run pigeon pair.');
    if (code) console.log(`In a direct message to Pigeon, send: pair ${code}`);
    bridge = new SlackBridge(
      config,
      store,
      await readSecret('bot'),
      await readSecret('app'),
      code,
      async () => {
        await exec(config.codexBin, ['app-server', 'daemon', 'start'], { timeout: 15000 });
      },
    );
    await bridge.start();
    const stop = async () => {
      await cleanup();
      process.exit(0);
    };
    process.on('SIGTERM', () => void stop());
    process.on('SIGINT', () => void stop());
    if (pair) {
      while (!config.userId) await new Promise((r) => setTimeout(r, 250));
      await cleanup();
      const cli = await installService(fileURLToPath(import.meta.url));
      await agentSetup(config.codexBin, cli);
      console.log('Paired. Pigeon will start automatically when you log in.');
      process.exit(0);
    }
  } catch (e) {
    await cleanup();
    throw e;
  }
}
run().catch((e) => {
  console.error(
    command === 'setup' ? 'Setup failed. Check Slack installation and Keychain access.' : e.message,
  );
  process.exitCode = 1;
});
